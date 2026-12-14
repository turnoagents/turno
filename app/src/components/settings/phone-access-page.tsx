import { PhoneAccessPanel } from "@/components/settings/phone-access";

/**
 * "Access from a phone": the switch, the request waiting for an answer, and the phones that already
 * have one. Its own page because it is a decision the person comes back to, not a line in a list of
 * settings — and because the screen it replaces (a pairing code inside This computer) no longer
 * exists in the product.
 */
export function PhoneAccessPage() {
  return <PhoneAccessPanel />;
}
