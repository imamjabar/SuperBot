/** Every body a bot can wear: the gradient catalog plus the Halloween bodies. */
import { z } from "zod";
import { BOT_BODY_IDS } from "./bot-body-runtime.js";
export { BOT_BODY_IDS, botBodyId, COSTUME_FOR_COLOR, isHalloweenBody, } from "./bot-body-runtime.js";
export const botBodySchema = z.enum(BOT_BODY_IDS);
