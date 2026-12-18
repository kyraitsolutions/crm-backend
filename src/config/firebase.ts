import { readFileSync } from "node:fs";
import { cert, getApps, initializeApp, type App, type ServiceAccount } from "firebase-admin/app";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import { config } from "./index.js";
import { HttpError } from "../utils/http.error.js";

/**
 * The service account key, from either:
 * - FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY (values from the key file), or
 * - FIREBASE_SERVICE_ACCOUNT_PATH (path to the key file).
 */
function serviceAccount(): ServiceAccount {
  const { projectId, clientEmail, privateKey, serviceAccountPath } = config.firebase;
  if (projectId && clientEmail && privateKey) {
    // .env often keeps the key on one line with literal "\n": turn them back into line breaks.
    return { projectId, clientEmail, privateKey: privateKey.replace(/\\n/g, "\n") };
  }
  if (serviceAccountPath) return JSON.parse(readFileSync(serviceAccountPath, "utf8"));
  throw HttpError.internal(
    "Firebase is not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY.",
  );
}

/** A key is set (either way), so pushes can be sent. */
export function isFirebaseConfigured(): boolean {
  const { projectId, clientEmail, privateKey, serviceAccountPath } = config.firebase;
  return Boolean((projectId && clientEmail && privateKey) || serviceAccountPath);
}

// Created on first use, not at import, so a missing key only breaks Firebase calls
// and never the whole server (same idea as razorpay.ts).
export function getFirebaseApp(): App {
  return getApps()[0] ?? initializeApp({ credential: cert(serviceAccount()) });
}

/** Push notifications: `firebaseMessaging().send({ token, notification })`. */
export const firebaseMessaging = (): Messaging => getMessaging(getFirebaseApp());
