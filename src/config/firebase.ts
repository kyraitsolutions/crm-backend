import { readFileSync } from "node:fs";
import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import { config } from "./index.js";
import { HttpError } from "../utils/http.error.js";

// Created on first use, not at import, so a missing key only breaks Firebase calls
// and never the whole server (same idea as razorpay.ts).
export function getFirebaseApp(): App {
  const existing = getApps()[0];
  if (existing) return existing;

  const keyPath = config.firebase.serviceAccountPath;
  if (!keyPath) {
    throw HttpError.internal("Firebase is not configured. Set FIREBASE_SERVICE_ACCOUNT_PATH.");
  }
  return initializeApp({ credential: cert(JSON.parse(readFileSync(keyPath, "utf8"))) });
}

/** Push notifications: `firebaseMessaging().send({ token, notification })`. */
export const firebaseMessaging = (): Messaging => getMessaging(getFirebaseApp());
