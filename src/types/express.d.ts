import { AuthUser } from "./common.ts";

declare global {
  namespace Express {
    interface User extends AuthUser {}
    interface Request {
      user?: AuthUser;
      webhook?: {
        accountId: string|Types.ObjectId;
        organizationId:string| Types.ObjectId;
        webhookId: string|Types.ObjectId;
        /** The user who created the token (leads it adds are logged as theirs). */
        createdBy?: string|Types.ObjectId;
        // permissions: string[];
      };
    }
  }
}

export {};
