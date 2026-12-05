import { HttpError } from "../utils/http.error.js";
import mongoose, { ClientSession } from "mongoose";
import {
  CreateUserDto,
  RegisterDto,
  UserDto,
  UserResponseDto,
} from "../dtos/index.js";
import { CreateUserProfileDto } from "../dtos/userprofile.dto.js";
import { Plan } from "../models/subscription.model.js";
import { PLAN_CODE } from "../constants/subscription.constant.js";
import { UserRepository } from "../repositories/user.repository.js";
import { UserProfileRepository } from "../repositories/userprofile.repository.js";
import { TGoogleUser, TUser, TUserLogin } from "../types/index.js";
import { JwtUtil, PasswordUtil } from "../utils/index.js";
import { SubscriptionRepository } from "./../repositories/subscription.repository.js";
import { EmailService } from "./email.service.js";
import { otpService } from "../container.js";
import logger from "../utils/logger.js";
import redisClient from "../config/redis.js";
import { config } from "../config/index.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Same rules as the sign-up form (Figma "Create account"): 8+ chars, upper + lower,
// a number and a special character. Only applied to NEW passwords, never to sign-in.
const PASSWORD_RULES = [/.{8,}/, /[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/];

const clean = (value: unknown, max = 100) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

function validateRegistration(dto: RegisterDto) {
  const email = clean(dto?.email, 254).toLowerCase();
  const password = typeof dto?.password === "string" ? dto.password : "";
  const firstName = clean(dto?.firstName, 60);
  const lastName = clean(dto?.lastName, 60);
  const rawPhone = clean((dto as { phone?: string })?.phone, 30);
  const phone = rawPhone ? rawPhone.replace(/[^\d+]/g, "") : undefined;

  if (!EMAIL_PATTERN.test(email)) {
    throw HttpError.badRequest("Enter a valid email address", undefined, "INVALID_EMAIL");
  }
  if (!firstName) {
    throw HttpError.badRequest("First name is required", undefined, "FIRST_NAME_REQUIRED");
  }
  if (password.length > 128 || !PASSWORD_RULES.every((rule) => rule.test(password))) {
    throw HttpError.badRequest(
      "Password needs at least 8 characters, upper and lowercase letters, a number and a special character",
      undefined,
      "WEAK_PASSWORD",
    );
  }
  if (phone && !/^\+?\d{7,15}$/.test(phone)) {
    throw HttpError.badRequest("Enter a valid phone number", undefined, "INVALID_PHONE");
  }
  return { email, password, firstName, lastName, phone };
}

/** Redis helpers on the sign-in path must never turn a Redis outage into a failed login. */
async function safeRedis<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    logger.warn("Redis unavailable on auth path; continuing", { error: (error as Error)?.message });
    return fallback;
  }
}

export class UserService {
  constructor(
    private userRepository: UserRepository,
    private userProfileRepository: UserProfileRepository,
    private subscriptionRepository: SubscriptionRepository,
    private emailService: EmailService,
  ) {}

  async register(dto: RegisterDto): Promise<UserDto> {
    // Validate before opening a transaction (cheap failures stay cheap).
    const input = validateRegistration(dto);

    const existingUser = await this.userRepository.findByEmail(input.email);
    if (existingUser) {
      throw HttpError.conflict(
        "An account with this email already exists",
        undefined,
        "EMAIL_ALREADY_REGISTERED",
      );
    }

    const [hashedPassword, role, defaultPlan] = await Promise.all([
      PasswordUtil.hash(input.password),
      this.userRepository.findRole("ADMIN"),
      this.resolveDefaultUserPlan(),
    ]);

    const session = await mongoose.startSession();
    let newUser: TUser;
    try {
      session.startTransaction();

      newUser = await this.userRepository.create(
        new CreateUserDto({
          email: input.email,
          password: hashedPassword,
          role: role?._id,
        } as Partial<CreateUserDto>),
        session,
      );

      await this.userProfileRepository.create(
        new CreateUserProfileDto({
          userId: newUser?.id as string,
          firstName: input.firstName,
          lastName: input.lastName,
          phone: input.phone,
        }),
        session,
      );

      if (defaultPlan) {
        await this.subscriptionRepository.create(newUser.id as string, defaultPlan, session);
      }

      await session.commitTransaction();
    } catch (error) {
      await session.abortTransaction();
      // Two sign-ups with the same email at once: the unique index catches the second.
      if ((error as { code?: number })?.code === 11000) {
        throw HttpError.conflict(
          "An account with this email already exists",
          undefined,
          "EMAIL_ALREADY_REGISTERED",
        );
      }
      throw error;
    } finally {
      session.endSession();
    }

    logger.info("User registered", { userId: newUser?.id });

    // Non-blocking: a mail-queue hiccup must not fail sign-up.
    void this.emailService
      .queueWelcomeEmail(input.email, `${config.url.frontendUrl || "https://crm.kyraitsolutions.com"}/login`)
      .catch((error) => logger.warn("Welcome email not queued", { error: (error as Error)?.message }));

    // Before: returned the raw user document, including the password hash.
    const token = JwtUtil.sign({ userId: newUser.id as string, email: newUser.email });
    return {
      ...new UserDto({
        ...(newUser as any),
        userProfile: { firstName: input.firstName, lastName: input.lastName, phone: input.phone },
      }),
      token,
    };
  }

  async login(dto: TUserLogin): Promise<UserDto> {
    const email = typeof dto?.email === "string" ? dto.email.trim() : "";
    const password = typeof dto?.password === "string" ? dto.password : "";
    if (!email || !password) {
      throw HttpError.badRequest("Email and password are required");
    }

    // Brute-force guard per email. Fails OPEN: if Redis is down, sign-in still works.
    const failKey = `login:fail:${email.toLowerCase()}`;
    const failures = await safeRedis(() => redisClient.get(failKey), 0);
    if (Number(failures) >= config.auth.loginMaxFailures) {
      throw HttpError.tooManyRequests(
        "Too many failed sign-in attempts. Try again in a few minutes or reset your password.",
        undefined,
        "LOGIN_RATE_LIMITED",
      );
    }

    const user = await this.userRepository.findByEmail(email);
    const isPasswordValid =
      !!user?.password && (await PasswordUtil.compare(password, user.password));

    if (!user || !isPasswordValid) {
      await safeRedis(
        () => redisClient.incrementRateLimit(failKey, config.auth.loginFailureWindowSeconds * 1000),
        0,
      );
      throw HttpError.unauthorized("Invalid credentials");
    }

    void safeRedis(() => redisClient.del(failKey), undefined);

    const userDto = new UserDto(user as any);
    const token = JwtUtil.sign({
      userId: user.id as string,
      email: user.email,
    });

    return { ...userDto, token };
  }

  // ─── Sign in with OTP (email) ───────────────────────────────────────────────
  // Separate Redis namespace ("login:") so a password-reset code can't be used to
  // sign in and vice versa. Responses never reveal whether an email is registered.
  private loginOtpKey(email: string): string {
    return `login:${email}`;
  }

  async requestLoginOTP(email: string): Promise<Record<string, never>> {
    if (!email) throw HttpError.badRequest("Email is required");

    const sendsKey = `otp:login:sends:${email.toLowerCase()}`;
    const sends = await redisClient.incrementRateLimit(sendsKey, config.auth.otpSendWindowSeconds * 1000);
    if (sends > config.auth.otpMaxSends) {
      throw HttpError.tooManyRequests(
        "Too many codes requested. Try again in a few minutes.",
        undefined,
        "OTP_RATE_LIMITED",
      );
    }

    // Exact match, same as password login.
    const user = await this.userRepository.findByEmail(email);
    if (user) {
      const otp = await otpService.issueOTP(this.loginOtpKey(email));
      await this.emailService.queueOTPEmail(email, otp);
    }
    return {};
  }

  async verifyLoginOTP(email: string, otp: string): Promise<UserDto> {
    if (!email || !otp) throw HttpError.badRequest("Email and code are required");

    let isValid = false;
    try {
      isValid = await otpService.verifyOTP(this.loginOtpKey(email), otp);
    } catch (error) {
      const message = (error as Error)?.message ?? "";
      if (message.includes("expired")) {
        throw HttpError.badRequest("Code expired. Request a new code.", undefined, "OTP_EXPIRED");
      }
      if (message.includes("Too many")) {
        throw HttpError.badRequest(message, undefined, "OTP_TOO_MANY_ATTEMPTS");
      }
      throw error;
    }
    if (!isValid) {
      throw HttpError.unauthorized("Invalid code", undefined, "OTP_INVALID");
    }

    const user = await this.userRepository.findByEmail(email);
    if (!user) {
      throw HttpError.unauthorized("Invalid code", undefined, "OTP_INVALID");
    }

    // Same response as password login: { ...user, token }.
    const userDto = new UserDto(user as any);
    const token = JwtUtil.sign({ userId: user.id as string, email: user.email });
    return { ...userDto, token };
  }

  async forgotPassword(email: string): Promise<any> {
    try {
      const existingUser = await this.userRepository.findByEmail(email);

      if (!existingUser) {
        throw HttpError.badRequest("This email is not registered with us");
      }

      const otp = await otpService.issueOTP(email);
      // tested with welcome mail, send otp here on mail for now , later on whatsapp
      this.emailService.queueOTPEmail(email, otp);
      return {};
    } catch (error) {
      throw error;
    }
  }

  async verifyOTP(email: string, otp: string): Promise<string> {
    try {
      const isValid = await otpService.verifyOTP(email, otp);

      if (!isValid) {
        throw HttpError.unauthorized("Invalid OTP");
      }

      const payload = {
        email: email,
        purpose: "password_reset",
      };

      const expiresIn = "10m";
      const resetToken = JwtUtil.shortLivedToken(payload, expiresIn);
      return resetToken;
    } catch (error) {
      throw error;
    }
  }

  async resetPassword(resetToken: string, newPassword: string): Promise<any> {
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      let payload: any;
      try {
        payload = JwtUtil.verify(resetToken);
      } catch {
        throw HttpError.unauthorized("Reset link expired or invalid. Please start over.");
      }

      if (payload.purpose !== "password_reset") {
        throw HttpError.unauthorized("Invalid reset token");
      }

      const existingUser = await this.userRepository.findByEmail(payload.email);
      if (!existingUser) {
        throw HttpError.notFound("User not found");
      }

      const hashedPassword = await PasswordUtil.hash(newPassword);
      await this.userRepository.update(
        existingUser.id,
        { password: hashedPassword },
        session,
      );
      await session.commitTransaction();
      return { email: payload.email };
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }

  async findOrCreateGoogleUser(
    authUser: TGoogleUser,
  ): Promise<UserResponseDto> {
    const googleId = authUser.id;
    const email = authUser.emails?.[0]?.value;
    const profilePicture = authUser.photos?.[0]?.value;
    const firstName = authUser.name?.givenName;
    const lastName = authUser.name?.familyName;

    if (!email) throw HttpError.badRequest("Google profile does not contain email");

    // 1. Check if user already registered with this googleId
    let user = await this.userRepository.findByGoogleId(googleId);

    if (user) {
      // User already connected with Google → do NOT update email/googleId
      return new UserResponseDto(user);
    }

    // 2. If googleId not found, check if user exists by email
    user = await this.userRepository.findByEmail(email);

    if (user) {
      // Existing user (ex: team member), but missing googleId
      user = await this.userRepository.update(user?.id as string, {
        email,
        googleId,
      });

      if (!user) throw HttpError.notFound("User not found");
      return new UserResponseDto(user);
    }

    // find role of Admin
    const role = await this.userRepository.findRole("ADMIN");

    // 3. New Google user → create user
    const userData = {
      email,
      googleId,
      role: role?._id,
    };

    // 4. Create user
    const userDataPayloadDto = new CreateUserDto(userData);
    const newUser = await this.userRepository.create(userDataPayloadDto);

    // 5. Create user profile
    const userProfileDto = new CreateUserProfileDto({
      userId: newUser?.id as string,
      profilePicture,
      firstName,
      lastName,
    });

    await this.userProfileRepository.create(userProfileDto);

    const defaultPlan = await this.resolveDefaultUserPlan();
    if (defaultPlan) {
      await this.subscriptionRepository.create(newUser.id as string, defaultPlan);
    }

    this.emailService.queueWelcomeEmail(
      email,
      "https://crm.kyraitsolutions.com/login",
    );

    if (!newUser) throw HttpError.notFound("User not found");

    return new UserResponseDto(newUser);
  }
  async getUserById(id: string): Promise<TUser | null> {
    const user = await this.userRepository.findById(id);
    return user;
  }
  async updateUser(
    id: string,
    data: Partial<TUser>,
    session?: ClientSession,
  ): Promise<UserDto> {
    const user = await this.userRepository.update(id, data, session);

    if (!user) {
      throw HttpError.notFound("User not found");
    }
    return new UserDto(user as any);
  }
  async deleteUser(id: string): Promise<boolean> {
    return this.userRepository.delete(id);
  }
  async generateToken(userId: string, email: string): Promise<string> {
    return JwtUtil.sign({ userId, email });
  }

  // Cached for 5 minutes: it was up to 3 sequential queries on every sign-up.
  private static planCache: { id: string | null; at: number } | null = null;

  private async resolveDefaultUserPlan(): Promise<string | null> {
    const cached = UserService.planCache;
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.id;
    const plan =
      (await Plan.findOne({ code: PLAN_CODE.TRIAL })) ||
      (await Plan.findOne({ name: "free" })) ||
      (await Plan.findOne({ code: PLAN_CODE.STARTER }));
    const id = plan ? String(plan._id) : null;
    UserService.planCache = { id, at: Date.now() };
    return id;
  }
}
