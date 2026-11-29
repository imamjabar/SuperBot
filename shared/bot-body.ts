/** Every body a bot can wear: the gradient catalog plus the Halloween bodies. */

import { z } from "zod";
import { BOT_BODY_IDS } from "./bot-body-runtime.ts";

export {
  BOT_BODY_IDS,
  botBodyId,
  COSTUME_FOR_COLOR,
  isHalloweenBody,
  type BotBodyId,
} from "./bot-body-runtime.ts";

export const botBodySchema = z.enum(BOT_BODY_IDS);
