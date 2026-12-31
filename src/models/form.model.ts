import mongoose, { model } from "mongoose";

const formSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    accountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Account",
      required: true,
      index: true,
    },
    status: { type: Boolean, require: true, default: true },
    formTitle: { type: String, required: true },
    formDescription: { type: String },
    headerImage: { type: String },
    // Unique per workspace (see the index below); it used to be unique across every customer.
    formName: { type: String, required: true },
    formFields: {
      name: { type: Boolean, default: true },
      phoneNumber: { type: Boolean, default: true },
      email: { type: Boolean, default: false },
      message: { type: Boolean, default: false },
      company: { type: Boolean, default: false },
      customFields: [
        {
          _id: false,
          label: String,
          key: String,
          // text | textarea | email | phone | dropdown | checkbox | consent (old forms: text)
          type: { type: String, default: "text" },
          required: Boolean,
          placeholder: String,
          options: [String],
        },
      ],
    },
    successMessage: { type: String },
    successCTA: {
      type: String,
      enum: ["phone", "whatsapp", "sms", "email", "open_website"],
    },
    successCTADestination: { type: String }, // e.g. URL, phone number, etc.
    // After a submission, send the visitor to this page (the website's thank-you page)
    // instead of showing the success message. Empty: show the message.
    redirectUrl: { type: String, default: "" },
    buttonText: { type: String, default: "Submit" },
    // New leads from this form are assigned to this team member.
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_, ret) {
        delete (ret as any).__v;
        return ret;
      },
    },
  },
);

// Indexes for better performance
formSchema.index({ userId: 1 });
formSchema.index({ accountId: 1 });
formSchema.index({ accountId: 1, formName: 1 }, { unique: true });
formSchema.index({ createdAt: -1 });

export const FormModel = model("Form", formSchema);
