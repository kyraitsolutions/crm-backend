import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import { ENV } from "../constants/index.js";
import { config } from "../config/index.js";
import redisClient from "../config/redis.js";
import { HttpError } from "../utils/http.error.js";
import { LoginDto, RegisterDto } from "../dtos/index.js";
import { OrganizationMember } from "../models/organizationMember.model.js";

import { userAggregateService, userService } from "../container.js";
import httpResponse from "../utils/http.response.js";
import { TRole } from "../types/roles-permissions.type.js";
import { buildProfileUpdate } from "../dtos/profile-update.dto.js";
import { UserProfileModel } from "../models/userProfile.model.js";

export class UserController {
  register = async (req: Request,res: Response,next: NextFunction): Promise<void> => {
    try {
      // Sign-ups per IP per hour (REGISTER_MAX_PER_HOUR, default 10). Fails open.
      const ip = String(req.ip || req.socket?.remoteAddress || "unknown");
      try {
        const count = await redisClient.incrementRateLimit(`register:ip:${ip}`, 60 * 60 * 1000);
        if (count > config.auth.registerMaxPerHour) {
          throw HttpError.tooManyRequests(
            "Too many sign-ups from this network. Try again later.",
            undefined,
            "REGISTER_RATE_LIMITED",
          );
        }
      } catch (error) {
        if (error instanceof HttpError) throw error;
      }

      const registerDto = new RegisterDto(req.body);
      const result = await userService.register(registerDto);

      httpResponse(req, res, 201, "User registered successfully", {
        doc: result
      });
      // res.status(201).json(result);
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  login = async (req: Request,res: Response,next: NextFunction): Promise<void> => {
    try {
      const loginDto = new LoginDto(req.body);
      const result = await userService.login(loginDto);
      httpResponse(req, res, 200, "User logged in successfully", {
        doc: result
      });
      // res.status(200).json(result);
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  requestLoginOTP = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
      await userService.requestLoginOTP(email);
      // Same reply whether or not the email is registered.
      httpResponse(req, res, 200, "If this email has a Kyra account, a sign-in code is on its way", {
        doc: {},
      });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  verifyLoginOTP = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
      const otp = typeof req.body?.otp === "string" ? req.body.otp.trim() : "";
      const result = await userService.verifyLoginOTP(email, otp);
      httpResponse(req, res, 200, "User logged in successfully", { doc: result });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  // Response shapes (201, doc) are unchanged for clients already in production.
  forgotPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const email = typeof req.body?.email === "string" ? req.body.email : "";
      await userService.forgotPassword(email);
      // Same reply whether or not the email is registered.
      httpResponse(req, res, 201, "If this email has a Kyra account, a reset link is on its way", {
        doc: {},
      });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  verifyOTP = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { email, otp } = req.body ?? {};
      const resetToken = await userService.verifyOTP(email, otp);
      httpResponse(req, res, 201, "Code verified", { doc: resetToken });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  checkResetToken = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await userService.checkResetToken(req.body?.resetToken);
      httpResponse(req, res, 200, "Reset link is valid", { doc: result });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  resetPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { resetToken, newPassword } = req.body ?? {};
      const result = await userService.resetPassword(resetToken, newPassword);
      httpResponse(req, res, 201, "Password updated", { doc: result });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  // Mobile app: body { idToken } from native Google sign-in.
  loginWithGoogle = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const idToken = typeof req.body?.idToken === "string" ? req.body.idToken : "";
      const result = await userService.loginWithGoogleIdToken(idToken);
      httpResponse(req, res, 200, "User logged in successfully", { doc: result });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  googleCallback = async (req: Request,res: Response,next: NextFunction): Promise<void> => {
    try {
      const user = req.user as any;

      const token = await userService.generateToken(user.id, user.email);

      const platform = req.query.state;

      const redirectUrl =
        platform === "mobile"
          ? "kyra://auth/callback"
          : ENV.FRONTEND.CALLBACK_URL;
      res.redirect(`${redirectUrl}?token=${token}`);
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  getMe = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req?.user?.id;
      const includes = req.query.includes as string;
      const role = req.user?.role as Pick<TRole, "id" | "name" | "level">;
      let includesArray = null;

      if (includes) {
        includesArray = includes?.split(",").map((i) => i.trim());
      }

      const result = await userAggregateService.getMe(
        userId as string,
        role,
        includesArray || [],
      );

      httpResponse(req,res,200,"User information fetched successfully",
        result,
      );
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  getProfile = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const user = req.user;
      const { include } = req.query;

      const includes =
        (include as string)?.split(",")?.map((i) => i.trim()) || [];

      let organization = null;

      if (includes.includes("organization")) {
        const organizationDetails = await OrganizationMember.findOne({
          userId: user?.id,
        }).populate("organizationId", "name");

        organization = organizationDetails?.organizationId;
      }

      // const organizations = memberships.map((m) => ({
      //   id: m.organizationId._id,
      //   name: m.,
      //   role: m.role,
      // }));

      httpResponse(req, res, 200, "Account information fetched successfully", {
        docs: {
          ...user,
          ...(organization && { organization }),
        },
      });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  
  updateProfile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = (req.user as any).id;
      const set = buildProfileUpdate(req.body);
      const updatedUser = Object.keys(set).length
        ? await UserProfileModel.findOneAndUpdate({ userId }, { $set: set }, { new: true }).lean()
        : await UserProfileModel.findOne({ userId }).lean();
      if (!updatedUser) throw HttpError.notFound("Profile not found.", undefined, "PROFILE_NOT_FOUND");
      const { _id, ...doc } = updatedUser as Record<string, unknown>;
      httpResponse(req, res, 200, "User profile updated successfully", {
        doc: { ...doc, id: _id },
      });
    } catch (error) {
      handleRouteError("UserController", error, next, req);
    }
  };

  // updateProfile = async (
  //   req: Request,
  //   res: Response,
  //   next: NextFunction,
  // ): Promise<void> => {
  //   try {
  //     const userId = (req.user as any).id;
  //     const updateDto = new UpdateUserDto(req.body);
  //     const updatedUser = await this.userService.updateUser(userId, updateDto);
  //     res.status(200).json(updatedUser);
  //   } catch (error) {
  //     handleRouteError("UserController", error, next, req);
  //   }
  // };

  // deleteProfile = async (
  //   req: Request,
  //   res: Response,
  //   next: NextFunction,
  // ): Promise<void> => {
  //   try {
  //     const userId = (req.user as any).id;
  //     await this.userService.deleteUser(userId);
  //     res.status(204).send();
  //   } catch (error) {
  //     handleRouteError("UserController", error, next, req);
  //   }
  // };
}
