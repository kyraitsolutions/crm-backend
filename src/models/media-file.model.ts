import { Schema, Types, model } from "mongoose";

// A file uploaded to a workspace's media library (Settings › Data › Storage). Stored in S3 under
// media-library/<accountId>/; recorded only after the upload was checked (size, type, file signature).

export interface IMediaFile {
  accountId: Types.ObjectId;
  kind: "image" | "video" | "audio" | "document";
  name: string;
  key: string;
  size: number;
  mimeType: string;
  uploadedBy?: Types.ObjectId;
  verifiedAt: Date;
  /** In the recycle bin (restorable for 30 days). */
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const MediaFileSchema = new Schema<IMediaFile>(
  {
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    kind: { type: String, enum: ["image", "video", "audio", "document"], required: true },
    name: { type: String, required: true, maxlength: 200 },
    key: { type: String, required: true, unique: true },
    size: { type: Number, required: true, min: 1 },
    mimeType: { type: String, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: { type: Date, required: true },
    deletedAt: { type: Date },
  },
  { timestamps: true },
);

MediaFileSchema.index({ accountId: 1, kind: 1, createdAt: -1 });

export const MediaFileModel = model<IMediaFile>("MediaFile", MediaFileSchema);
