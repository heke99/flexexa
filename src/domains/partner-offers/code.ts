export const partnerCodes = ["gridex"] as const;
export type PartnerCode = typeof partnerCodes[number];

export function partnerCode(value: unknown): PartnerCode | null {
  return typeof value === "string" && partnerCodes.includes(value as PartnerCode) ? value as PartnerCode : null;
}
