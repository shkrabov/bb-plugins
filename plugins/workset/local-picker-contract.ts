import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const localPickerResult = z.object({ path: z.string().nullable() }).strict();
export const localPickerContract = defineRpcContract({
  pickFolder: { input: z.null(), output: localPickerResult },
});
