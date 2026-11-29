import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import { msg } from "../i18n.ts";
import {
  errorDisplayMessage,
  thrownErrorMessage,
  translatableDetail,
  translatableError,
} from "./translatable.ts";

const decodeDefect = Schema.decodeUnknownSync(Schema.Defect());

describe("thrownErrorMessage", () => {
  it("shows the message of an Error defect that came back over RPC, and nothing for a string", () => {
    const defect = decodeDefect({
      name: "NotOfferedByHost",
      message: "This host does not offer projectClone.start.",
    });
    const error = Cause.squash(Cause.die(defect));

    expect(thrownErrorMessage(error)).toBe("This host does not offer projectClone.start.");
    expect(thrownErrorMessage(decodeDefect("a string defect"))).toBeNull();
  });

  it("shows an error's marked text, joined by a space", () => {
    const error = translatableError(
      msg("{host} disconnected.", { host: "Sprocket's host" }),
      msg("Reconnect to continue."),
    );

    expect(error.message).toBe("Sprocket's host disconnected. Reconnect to continue.");
    expect(thrownErrorMessage(error)).toBe(error.message);
  });
});

describe("translatableDetail", () => {
  it("keeps the English detail beside the marked sentences", () => {
    const detail = translatableDetail(msg("{host} did not respond.", { host: "catalog-portal" }));

    expect(detail).toEqual({
      detail: "catalog-portal did not respond.",
      i18nMessage: ["catalog-portal did not respond."],
    });
    expect(errorDisplayMessage(detail)).toBe("catalog-portal did not respond.");
  });
});
