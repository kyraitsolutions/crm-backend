import crypto from "crypto";
import { HttpError } from "../utils/http.error.js";
import redisClient from "../config/redis.js";
import { config } from "../config/index.js";
import { OTPUtil } from "../utils/otp.util.js";




export class OTPService {
    async issueOTP(email: string): Promise<string> {

        const otp = await OTPUtil.generateOTP();
        const hashed = await OTPUtil.hashOTP(otp);

        const redisKey = await OTPUtil.otpRedisKey(email);
        const attemptsKey = await OTPUtil.otpAttemptsKey(email);

        // saved hased into redis for temparory session, and return plain otp 
        await redisClient.set(redisKey, hashed, config.auth.otpTtlSeconds);
        await redisClient.del(attemptsKey);
        return otp;
    }

    /** Drops an unused code (e.g. after the password was reset another way). */
    async clearOTP(email: string): Promise<void> {
        await redisClient.del(await OTPUtil.otpRedisKey(email));
        await redisClient.del(await OTPUtil.otpAttemptsKey(email));
    }

    async verifyOTP(email: string, submittedOtp: string): Promise<boolean> {

        const key = await OTPUtil.otpRedisKey(email);
        const attemptsKey = await OTPUtil.otpAttemptsKey(email);


        const storedHash = await redisClient.get(key);
        // const storedHash = "jhg";

        if (!storedHash) {
            throw HttpError.badRequest("OTP expired or not requested. Please request a new one.")
        }
        const attempts = await redisClient.incrementRateLimit(attemptsKey, config.auth.otpTtlSeconds * 1000)

        if (attempts > config.auth.maxAttempts) {
            await redisClient.del(key);
            throw HttpError.badRequest("Too many attempts. Please request a new code.");
        }
        // fetch hashed otp from radis match and check all the condition and delete key later once success
        const submittedHashOtp = await OTPUtil.hashOTP(submittedOtp);
        // Constant-time compare (both are 64-char sha256 hex).
        const stored = String(storedHash);
        const isValid =
            stored.length === submittedHashOtp.length &&
            crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(submittedHashOtp));
        if (isValid) {
            await redisClient.del(key);
            await redisClient.del(attemptsKey);
        }

        return isValid;
    }
}