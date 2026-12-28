import { firebaseMessaging, isFirebaseConfigured } from "../../../config/firebase.js";
import logger from "../../../utils/logger.js";
import { PushDeviceModel } from "../models/push-device.model.js";

export type PushPlatform = "android" | "ios";

export type PushMessage = {
  title: string;
  body: string;
  /** Read by the app when the notification is tapped. Values must be strings. */
  data: Record<string, string>;
  /** Same tag replaces the older notification on the phone instead of stacking. */
  tag?: string;
};

type Device = { fid: string; rich: boolean };

/** What the app tells about the phone when it registers. All optional (older builds send none). */
export type PushDeviceInfo = {
  email?: string | null;
  deviceName?: string | null;
  osVersion?: string | null;
  appVersion?: string | null;
  permission?: string | null;
};

/** Firebase says this install is gone (app removed / data cleared): forget the phone. */
const GONE_DEVICE_ERRORS = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
  // Sending by Firebase Installation ID (fid): reinstall / data clear
  "messaging/installation-id-not-registered",
]);

/** FCM sendEach accepts up to 500 messages per call. */
const BATCH_SIZE = 500;

export class PushService {
  /** Push is optional: without a Firebase key the server simply sends none. */
  get isConfigured(): boolean {
    return isFirebaseConfigured();
  }

  async registerDevice(
    userId: string,
    fid: string,
    platform: PushPlatform,
    rich = false,
    info: PushDeviceInfo = {},
  ) {
    // Only overwrite details the app actually sent
    const details = Object.fromEntries(
      Object.entries(info).filter(([, value]) => value != null && value !== ""),
    );
    await PushDeviceModel.updateOne(
      { fid },
      { $set: { userId, platform, rich, ...details, lastSeenAt: new Date() } },
      { upsert: true },
    );
  }

  /** Logout: only the signed-in user's own phone can be removed. */
  async removeDevice(userId: string, fid: string) {
    await PushDeviceModel.deleteOne({ fid, userId });
  }

  /** Never throws: a failed push must not break the action that caused it. */
  async sendToUsers(userIds: string[], message: PushMessage): Promise<void> {
    if (!this.isConfigured || !userIds.length) return;
    try {
      const devices = await PushDeviceModel.find({ userId: { $in: userIds } })
        .select("fid rich")
        .lean<Device[]>();
      for (let start = 0; start < devices.length; start += BATCH_SIZE) {
        await this.sendBatch(devices.slice(start, start + BATCH_SIZE), message);
      }
    } catch (error) {
      logger.warn("Push notification send failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Rich phone: data only (title / body inside data), the app draws it, even
   * when closed. Older app: a normal notification that Android shows by itself.
   */
  private toFcmMessage(device: Device, message: PushMessage) {
    if (device.rich) {
      return {
        fid: device.fid,
        data: { ...message.data, title: message.title, body: message.body },
        android: { priority: "high" as const },
      };
    }
    return {
      fid: device.fid,
      notification: { title: message.title, body: message.body },
      data: message.data,
      android: {
        priority: "high" as const,
        notification: message.tag ? { tag: message.tag } : undefined,
      },
    };
  }

  private async sendBatch(devices: Device[], message: PushMessage) {
    if (!devices.length) return;
    const result = await firebaseMessaging().sendEach(
      devices.map((device) => this.toFcmMessage(device, message)),
    );

    const goneFids = result.responses
      .map((response, index) =>
        !response.success && GONE_DEVICE_ERRORS.has(response.error?.code || "")
          ? devices[index].fid
          : null,
      )
      .filter((fid): fid is string => Boolean(fid));
    if (goneFids.length) {
      await PushDeviceModel.deleteMany({ fid: { $in: goneFids } });
    }
    await this.saveDeliveryHealth(devices, result.responses, goneFids);
    if (result.failureCount > goneFids.length) {
      logger.warn("Some push notifications failed", {
        failed: result.failureCount - goneFids.length,
        error: result.responses.find((response) => !response.success)?.error?.code,
      });
    }
  }

  /** Per phone: last success, or failure count + last error (removed phones skipped). */
  private async saveDeliveryHealth(
    devices: Device[],
    responses: { success: boolean; error?: { code?: string } }[],
    goneFids: string[],
  ) {
    const now = new Date();
    const updates = responses
      .map((response, index) => ({ response, fid: devices[index].fid }))
      .filter(({ fid }) => !goneFids.includes(fid))
      .map(({ response, fid }) => ({
        updateOne: {
          filter: { fid },
          update: response.success
            ? { $set: { lastSuccessAt: now, failureCount: 0, lastError: null } }
            : {
                $set: { lastFailureAt: now, lastError: response.error?.code || "unknown" },
                $inc: { failureCount: 1 },
              },
        },
      }));
    if (updates.length) await PushDeviceModel.bulkWrite(updates, { ordered: false });
  }
}

export const pushService = new PushService();
