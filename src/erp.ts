import type { Erp, Vendor } from "./types.ts";

/** "(株)X", "株式会社X" and "X Co., Ltd." should all match X. */
export const normName = (s: string) =>
  s.normalize("NFKC").replace(/株式会社|\(株\)|co\.?,?\s*ltd\.?|inc\.?/gi, "").replace(/[\s.,]/g, "").toLowerCase();

export const findVendor = (erp: Erp, name: string): Vendor | undefined =>
  erp.vendors.find((v) => normName(v.name) === normName(name));
