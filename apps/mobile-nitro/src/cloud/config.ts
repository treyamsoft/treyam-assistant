// TREYAM Connect public configuration. Set these to your own Clerk instance and relay before shipping a store build.
export const CLERK_PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_TREYAM_CLERK_PUBLISHABLE_KEY ?? "";
export const CLERK_RELAY_JWT_TEMPLATE = "treyam-relay";
export const RELAY_URL = process.env.EXPO_PUBLIC_TREYAM_RELAY_URL ?? "https://relay.treyam.in";
