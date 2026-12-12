// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { DEFAULT_LOCALE } from "./locales";
import { LOCALE_STORAGE_KEY, resolveInitialLocale } from ".";

function docWithMeta(content: string | null) {
  const doc = document.implementation.createHTMLDocument("test");
  if (content !== null) {
    const meta = doc.createElement("meta");
    meta.setAttribute("name", "paperclip-ui-locale");
    meta.setAttribute("content", content);
    doc.head.appendChild(meta);
  }
  return doc;
}

function storageWith(value: string | null) {
  return { getItem: (key: string) => (key === LOCALE_STORAGE_KEY ? value : null) };
}

describe("resolveInitialLocale", () => {
  it("defaults to English without a server default or saved choice", () => {
    expect(resolveInitialLocale(docWithMeta(null), storageWith(null))).toBe(DEFAULT_LOCALE);
  });

  it("uses the server default from the ui-locale meta tag", () => {
    expect(resolveInitialLocale(docWithMeta("vi"), storageWith(null))).toBe("vi");
  });

  it("prefers the saved browser choice over the server default", () => {
    expect(resolveInitialLocale(docWithMeta("vi"), storageWith("en"))).toBe("en");
  });

  it("ignores unsupported locales", () => {
    expect(resolveInitialLocale(docWithMeta("xx"), storageWith("zz"))).toBe(DEFAULT_LOCALE);
  });
});
