import mongoose, { Schema } from "mongoose";

const userProfileSchema = new Schema(
  {
    // Indexed: every authenticated request joins the profile by userId ($lookup in
    // UserRepository.findById), which was a full collection scan without it.
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    firstName: { type: String },
    lastName: { type: String },
    profilePicture: { type: String },
    phone: { type: String },
    jobTitle: { type: String, trim: true },
    /** IANA zone, e.g. "Asia/Kolkata" (Settings → Profile). Empty: the browser's own. */
    timeZone: { type: String, trim: true },
    address: {
      city: { type: String },
      state: { type: String },
      country: { type: String },
      pincode: { type: String },
      addressLine1: { type: String },
      addressLine2: { type: String },
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_, ret) {
        const row = ret as { id?: unknown; _id?: unknown; __v?: unknown };
        row.id = row._id;
        delete row._id;
        delete row.__v;
        return row;
      },
    },
  },
);

export const UserProfileModel = mongoose.model(
  "UserProfile",
  userProfileSchema,
);
