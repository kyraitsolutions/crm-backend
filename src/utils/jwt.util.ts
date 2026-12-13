import jwt from "jsonwebtoken";
import { ENV } from "../constants/env.constants.js";

export interface JwtPayload {
  userId: string;
  email: string;
}
export interface ShortJwtPayload {
  email: string;
  purpose: string;
  /** Password-reset tokens: fingerprint of the password hash at issue time (makes the token one-time). */
  pwv?: string;
}

export class JwtUtil {
  private static readonly SECRET = ENV.AUTH.JWT_SECRET || "default-secret";
  private static readonly EXPIRES_IN = "7d";

  static sign(payload: JwtPayload): string {
    return jwt.sign(payload, this.SECRET, { expiresIn: this.EXPIRES_IN });
  }
  static inviteToken(payload: any): string {
    return jwt.sign(payload, this.SECRET, { expiresIn: this.EXPIRES_IN });
  }

  static verify(token: string): JwtPayload {
    return jwt.verify(token, this.SECRET) as JwtPayload;
  }

  /** `ttl` is honoured (it used to be ignored, so "10m" reset tokens lived 7 days). */
  static shortLivedToken(payload: ShortJwtPayload, ttl: jwt.SignOptions["expiresIn"]) {
    return jwt.sign(payload, this.SECRET, { expiresIn: ttl });
  }

  static decode(token: string): JwtPayload | null {
    return jwt.decode(token) as JwtPayload | null;
  }
}
