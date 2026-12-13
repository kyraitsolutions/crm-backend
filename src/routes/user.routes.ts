import { Router } from "express";
import { UserController } from "../controllers/user.controller.js";
import { AuthMiddleware } from "../middleware/index.js";

export class UserRouter {
  public router: Router;
  private userController: UserController;

  constructor() {
    this.router = Router();
    this.userController = new UserController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    this.router.post(
      "/register",
      this.userController.register.bind(this.userController),
    );

    this.router.post(
      "/login",
      this.userController.login.bind(this.userController),
    );
    this.router.post(
      "/login-otp/request",
      this.userController.requestLoginOTP.bind(this.userController),
    );
    this.router.post(
      "/login-otp/verify",
      this.userController.verifyLoginOTP.bind(this.userController),
    );
    this.router.post(
      "/forgot-password",
      this.userController.forgotPassword.bind(this.userController)
    );
    this.router.post(
      "/verify-otp",
      this.userController.verifyOTP.bind(this.userController)
    );
    this.router.post(
      "/reset-password/check",
      this.userController.checkResetToken.bind(this.userController),
    );
    this.router.post(
      "/reset-password",
      this.userController.resetPassword.bind(this.userController),
    );

    this.router.post(
      "/google/mobile",
      this.userController.loginWithGoogle.bind(this.userController),
    );

    this.router.get("/google", AuthMiddleware.googleAuth());

    this.router.get(
      "/google/callback",
      AuthMiddleware.googleCallback(),
      this.userController.googleCallback.bind(this.userController),
    );

    this.router.get(
      "/me",
      AuthMiddleware.authenticate,
      this.userController.getMe.bind(this.userController),
    );

    this.router.get(
      "/profile",
      AuthMiddleware.authenticate,
      this.userController.getMe.bind(this.userController),
    );

    this.router.post(
      "/profile/update",
       AuthMiddleware.authenticate,
      this.userController.updateProfile.bind(this.userController),
    )
  }

  public getRouter(): Router {
    return this.router;
  }
}
