import { HttpError } from "../utils/http.error.js";
import { parsePhoneInput } from "../utils/phone.util.js";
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
import type { ShortJwtPayload } from "../utils/jwt.util.js";
import { issueResetToken, passwordFingerprint } from "../utils/reset-token.util.js";
import { SubscriptionRepository } from "./../repositories/subscription.repository.js";
import { EmailService } from "./email.service.js";
import { otpService } from "../container.js";
import logger from "../utils/logger.js";
import redisClient from "../config/redis.js";
import { config } from "../config/index.js";
import { OAuth2Client } from "google-auth-library";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Same rules as the sign-up form (Figma "Create account"): 8+ chars, upper + lower,
// a number and a special character. Only applied to NEW passwords, never to sign-in.
const PASSWORD_RULES = [/.{8,}/, /[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/];

function assertStrongPassword(password: string) {
  if (password.length > 128 || !PASSWORD_RULES.every((rule) => rule.test(password))) {
    throw HttpError.badRequest(
      "Password needs at least 8 characters, upper and lowercase letters, a number and a special character",
      undefined,
      "WEAK_PASSWORD",
    );
  }
}

const clean = (value: unknown, max = 100) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

function validateRegistration(dto: RegisterDto) {
  const email = clean(dto?.email, 254).toLowerCase();
  const password = typeof dto?.password === "string" ? dto.password : "";
  const firstName = clean(dto?.firstName, 60);
  const lastName = clean(dto?.lastName, 60);

  if (!EMAIL_PATTERN.test(email)) {
    throw HttpError.badRequest("Enter a valid email address", undefined, "INVALID_EMAIL");
  }
  if (!firstName) {
    throw HttpError.badRequest("First name is required", undefined, "FIRST_NAME_REQUIRED");
  }
  assertStrongPassword(password);
  // Optional; checked for its country and stored as E.164 (400 INVALID_PHONE otherwise).
  const phone = parsePhoneInput((dto as { phone?: unknown })?.phone) || undefined;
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

  // ─── Password recovery ──────────────────────────────────────────────────────
  // Contract kept for clients already in production:
  //   forgot-password {email} → 201 · verify-otp {email, otp} → doc = resetToken · reset-password {resetToken, newPassword}
  // Added: the email also carries a one-click link (FRONTEND_URL/reset-password#token=…), and
  // reset-password/check {resetToken} lets the page say "link expired" before the user types.
  // Reset tokens are one-time: they carry a fingerprint of the password hash (`pwv`), so they
  // stop working as soon as the password changes.

  private resetOtpKey(email: string): string {
    return email.trim().toLowerCase();
  }

  private passwordFingerprint(user: TUser): string {
    return passwordFingerprint(user);
  }

  private issueResetToken(user: TUser, ttl: `${number}m`): string {
    return issueResetToken(user, ttl);
  }

  private buildResetUrl(token: string): string | undefined {
    const base = String(config.url.frontendUrl || "").replace(/\/$/, "");
    // Fragment, not query: browsers never send it to a server or in a Referer header.
    return base ? `${base}/reset-password#token=${encodeURIComponent(token)}` : undefined;
  }

  /** Same reply whether or not the email is registered (no account lookup by outsiders). */
  async forgotPassword(email: string): Promise<Record<string, never>> {
    const normalized = clean(email, 254);
    if (!EMAIL_PATTERN.test(normalized)) {
      throw HttpError.badRequest("Enter a valid email address", undefined, "INVALID_EMAIL");
    }

    const sendsKey = `otp:reset:sends:${normalized.toLowerCase()}`;
    const sends = await safeRedis(
      () => redisClient.incrementRateLimit(sendsKey, config.auth.otpSendWindowSeconds * 1000),
      0,
    );
    if (sends > config.auth.otpMaxSends) {
      throw HttpError.tooManyRequests(
        "Too many reset emails requested. Try again in a few minutes.",
        undefined,
        "OTP_RATE_LIMITED",
      );
    }

    const user = await this.userRepository.findByEmail(normalized);
    if (user) {
      const otp = await otpService.issueOTP(this.resetOtpKey(normalized));
      const resetUrl = this.buildResetUrl(
        this.issueResetToken(user, `${config.auth.resetLinkTtlMinutes}m`),
      );
      await this.emailService.queueOTPEmail(user.email, otp, resetUrl);
    }
    return {};
  }

  /** Code from the reset email → short-lived reset token (doc is the token string, as before). */
  async verifyOTP(email: string, otp: string): Promise<string> {
    const normalized = clean(email, 254);
    const code = clean(otp, 12);
    if (!normalized || !code) throw HttpError.badRequest("Email and code are required");

    let isValid = false;
    try {
      isValid = await otpService.verifyOTP(this.resetOtpKey(normalized), code);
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
    if (!isValid) throw HttpError.unauthorized("Invalid code", undefined, "OTP_INVALID");

    const user = await this.userRepository.findByEmail(normalized);
    if (!user) throw HttpError.unauthorized("Invalid code", undefined, "OTP_INVALID");

    return this.issueResetToken(user, "15m");
  }

  /** Validates a reset token and returns the user it belongs to. */
  private async resolveResetToken(resetToken: unknown): Promise<TUser> {
    const token = typeof resetToken === "string" ? resetToken.trim() : "";
    if (!token) {
      throw HttpError.unauthorized("This reset link is invalid.", undefined, "RESET_LINK_INVALID");
    }

    let payload: (ShortJwtPayload & { iat?: number }) | null = null;
    try {
      payload = JwtUtil.verify(token) as unknown as ShortJwtPayload & { iat?: number };
    } catch (error) {
      if ((error as Error)?.name === "TokenExpiredError") {
        throw HttpError.unauthorized(
          "This reset link has expired. Request a new one.",
          undefined,
          "RESET_LINK_EXPIRED",
        );
      }
      throw HttpError.unauthorized("This reset link is invalid.", undefined, "RESET_LINK_INVALID");
    }
    if (payload?.purpose !== "password_reset" || !payload.email) {
      throw HttpError.unauthorized("This reset link is invalid.", undefined, "RESET_LINK_INVALID");
    }

    const user = await this.userRepository.findByEmail(payload.email);
    if (!user) {
      throw HttpError.unauthorized("This reset link is invalid.", undefined, "RESET_LINK_INVALID");
    }

    if (payload.pwv) {
      if (payload.pwv !== this.passwordFingerprint(user)) {
        throw HttpError.unauthorized(
          "This reset link was already used. Request a new one.",
          undefined,
          "RESET_LINK_USED",
        );
      }
    } else {
      // Tokens issued before this release have no fingerprint (and lived 7 days):
      // honour them only inside the window they were meant to have.
      const ageSeconds = Date.now() / 1000 - Number(payload.iat ?? 0);
      if (!(ageSeconds >= 0 && ageSeconds <= 15 * 60)) {
        throw HttpError.unauthorized(
          "This reset link has expired. Request a new one.",
          undefined,
          "RESET_LINK_EXPIRED",
        );
      }
    }
    return user;
  }

  async checkResetToken(resetToken: unknown): Promise<{ email: string }> {
    const user = await this.resolveResetToken(resetToken);
    return { email: user.email };
  }

  async resetPassword(resetToken: unknown, newPassword: unknown): Promise<{ email: string }> {
    const password = typeof newPassword === "string" ? newPassword : "";
    const user = await this.resolveResetToken(resetToken);
    assertStrongPassword(password);

    // A single-document update is atomic; no transaction needed.
    await this.userRepository.update(user.id as string, {
      password: await PasswordUtil.hash(password),
    });

    // A successful reset clears the sign-in lockout and any unused reset code.
    void safeRedis(() => redisClient.del(`login:fail:${user.email.toLowerCase()}`), undefined);
    void safeRedis(() => otpService.clearOTP(this.resetOtpKey(user.email)), undefined);

    logger.info("Password reset completed", { userId: user.id });
    return { email: user.email };
  }

  // ─── Sign in with Google (mobile app) ───────────────────────────────────────
  // The app signs in with Google natively and sends the ID token. We check it
  // was issued for our Web client (GOOGLE_CLIENT_ID), then reply exactly like
  // password login: { ...user, token }.
  private googleTokenVerifier = new OAuth2Client();

  async loginWithGoogleIdToken(idToken: string): Promise<UserDto> {
    if (!idToken) throw HttpError.badRequest("Google ID token is required");
    if (!config.google.clientId) {
      throw HttpError.badRequest("Google sign-in is not configured", undefined, "GOOGLE_NOT_CONFIGURED");
    }

    let payload;
    try {
      const ticket = await this.googleTokenVerifier.verifyIdToken({
        idToken,
        audience: config.google.clientId,
      });
      payload = ticket.getPayload();
    } catch (error) {
      logger.warn("Google ID token rejected", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw HttpError.unauthorized("Google sign-in failed", undefined, "GOOGLE_TOKEN_INVALID");
    }

    if (!payload?.sub || !payload.email || payload.email_verified !== true) {
      throw HttpError.unauthorized("Google sign-in failed", undefined, "GOOGLE_TOKEN_INVALID");
    }

    const googleUser = await this.findOrCreateGoogleUser({
      id: payload.sub,
      displayName: payload.name ?? "",
      name: { givenName: payload.given_name ?? "", familyName: payload.family_name ?? "" },
      emails: [{ value: payload.email }],
      photos: payload.picture ? [{ value: payload.picture }] : [],
    });

    const user = await this.userRepository.findByEmail(googleUser.email);
    if (!user) throw HttpError.notFound("User not found");

    const userDto = new UserDto(user as any);
    const token = JwtUtil.sign({ userId: user.id as string, email: user.email });
    return { ...userDto, token };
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
      `${String(config.url.frontendUrl || "https://crm.kyraitsolutions.com").replace(/\/$/, "")}/login`,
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
