import { z } from "zod";
import {
  BOT_AVATAR_CROPS,
  BOT_AVATAR_URL_PATTERN,
  MASCOT_FACE_COLORS,
} from "./bot-avatar-runtime.ts";

export {
  AVATAR_FOCUS_CENTER,
  AVATAR_ZOOM_MAX,
  AVATAR_ZOOM_MIN,
  avatarCropRadius,
  BOT_AVATAR_CROPS,
  BOT_AVATAR_URL_PATTERN,
  botAvatarProfile,
  botAvatarUrlFromStoredPath,
  clampAvatarFocus,
  clampAvatarZoom,
  isBotAvatarUrl,
  MASCOT_FACE_COLORS,
  mascotFaceInk,
  type BotAvatarCrop,
  type BotAvatarProfile,
  type BotAvatarProfileInput,
  type MascotFaceColor,
} from "./bot-avatar-runtime.ts";

export const mascotFaceColorSchema = z.enum(MASCOT_FACE_COLORS);
export const botAvatarCropSchema = z.enum(BOT_AVATAR_CROPS);

/**
 * Custom avatars are deliberately limited to this app's attachment server.
 * Besides making persisted profiles portable across desktop/browser clients,
 * this prevents a bot profile from becoming an external tracking pixel or a
 * script-capable SVG.
 */
export const botAvatarUrlSchema = z
  .string()
  .regex(
    BOT_AVATAR_URL_PATTERN,
    "must be a stored PNG, JPEG, GIF, or WebP attachment",
  );
