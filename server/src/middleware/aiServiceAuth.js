import crypto from "crypto";
import { createHttpError } from "../utils/http.js";

const safeEqual = (left, right) => {
  const leftBuffer = Buffer.from(left || "");
  const rightBuffer = Buffer.from(right || "");
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
};

export const requireAiService = (req, _res, next) => {
  const configuredToken = process.env.AI_SERVICE_TOKEN;
  if (!configuredToken) {
    return next(createHttpError(503, "AI service authentication is not configured."));
  }

  if (!safeEqual(req.get("x-ai-service-token"), configuredToken)) {
    return next(createHttpError(401, "Invalid AI service credentials."));
  }

  // The current app has one implicit workspace owner and no login/session layer.
  // Identity is resolved here, never from an LLM-supplied user ID.
  req.auth = { userId: 1 };
  next();
};
