import { serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  checkProfile,
  decodeProfile,
  directoryAddress,
  type MerchantProfile,
  planIdFrom,
  profileToData,
  profileUnit,
  readDirectory,
} from "./directory.js";
import { AllowanceError } from "./errors.js";
import { enterpriseAddressOf, testToken } from "./scripts.js";

const KEY = "11".repeat(28);
const OTHER = "22".repeat(28);

const profile: MerchantProfile = {
  name: "Atlas API",
  merchant: { keyHash: KEY, address: enterpriseAddressOf(KEY, 0), settingsSeed: { txHash: "33".repeat(32), outputIndex: 0 } },
  token: testToken(),
  plans: [
    { id: "weekly", title: "Weekly quota", description: "API access, settled weekly.", price: 25_000_000n, interval: 604_800_000, suggestedPeriods: 4 },
  ],
  publishedAt: 1_800_000_000_000,
};

const cbor = (p: MerchantProfile) => serializeData(profileToData(p) as never);

function entry(p: MerchantProfile, unit: string, index = 0): UTxO {
  return {
    input: { txHash: "44".repeat(32), outputIndex: index },
    output: {
      address: directoryAddress(0),
      amount: [
        { unit: "lovelace", quantity: "2000000" },
        { unit, quantity: "1" },
      ],
      plutusData: cbor(p),
    },
  };
}

const fetcher = (utxos: UTxO[]) =>
  ({
    fetchAddressUTxOs: async (address: string) => utxos.filter((u) => u.output.address === address),
  }) as unknown as Parameters<typeof readDirectory>[0];

describe("merchant directory", () => {
  it("round-trips a profile through its datum", () => {
    expect(decodeProfile(cbor(profile))).toEqual(profile);
    expect(decodeProfile("d87980")).toBeNull();
  });

  it("refuses profiles a checkout could not use", () => {
    const bad = (change: Partial<MerchantProfile["plans"][number]>) => ({
      ...profile,
      plans: [{ ...profile.plans[0]!, ...change }],
    });
    expect(() => checkProfile(bad({ price: 0n }))).toThrow(AllowanceError);
    expect(() => checkProfile(bad({ interval: 1_000 }))).toThrow(AllowanceError);
    expect(() => checkProfile(bad({ id: "Has Spaces" }))).toThrow(AllowanceError);
    expect(() => checkProfile({ ...profile, plans: [] })).toThrow(AllowanceError);
    expect(() => checkProfile(profile)).not.toThrow();
  });

  it("lists the newest profile per merchant, and only ones minted by its key", async () => {
    const newer = { ...profile, name: "Atlas API v2", publishedAt: profile.publishedAt + 1 };
    // Someone else claims Atlas's key, but can only mint under their own policy.
    const forged = { ...profile, name: "Fake Atlas", publishedAt: profile.publishedAt + 2 };
    // Another merchant may pay out to any address, even one it does not hold
    // the key of (a treasury, a multisig): the profile is its own.
    const treasury = {
      ...profile,
      merchant: { ...profile.merchant, keyHash: OTHER },
      name: "Other Shop",
    };
    const found = await readDirectory(
      fetcher([
        entry(profile, profileUnit(KEY), 0),
        entry(newer, profileUnit(KEY), 1),
        entry(forged, profileUnit(OTHER), 2),
        entry(treasury, profileUnit(OTHER), 3),
      ]),
      0,
    );
    expect(found.map((e) => e.profile.name)).toEqual(["Atlas API v2", "Other Shop"]);
  });

  it("makes plan ids from titles", () => {
    expect(planIdFrom("Pro plan · monthly")).toBe("pro-plan-monthly");
    expect(planIdFrom("Ñandú Café")).toBe("nandu-cafe");
    expect(planIdFrom("Pro", ["pro"])).toBe("pro-2");
    expect(planIdFrom("···")).toBe("plan");
  });
});
