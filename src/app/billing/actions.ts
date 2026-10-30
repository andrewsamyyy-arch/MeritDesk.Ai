"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { BILLING_ROLES, ForbiddenRoleError, getCurrentTenant, requireRole } from "@/lib/tenant";
import { BillingRequestError, openBillingPortal, startCheckout } from "@/lib/billing/service";
import { BillingNotConfiguredError } from "@/lib/billing/stripe";
import { resolveConnectorOrigin } from "@/services/connector/config";

// The Billing page's two buttons, as form actions: each checks the role
// (owner/admin only), does its Stripe call through src/lib/billing/service.ts
// and sends the browser to Stripe's hosted page. An expected refusal goes
// back to the page as ?error=, where it is shown; redirect() is called
// outside the try block, as Next requires.

/** Stripe's return links use the app's public origin (CONNECTOR_PUBLIC_ORIGIN; in development the request's host). */
async function currentOrigin(): Promise<string> {
  const { origin } = resolveConnectorOrigin(await headers());
  if (!origin) throw new BillingRequestError("The app's public address (CONNECTOR_PUBLIC_ORIGIN) is not configured. Ask the platform's operator.");
  return origin;
}

function errorRedirect(message: string): never {
  redirect(`/billing?error=${encodeURIComponent(message)}`);
}

export async function startCheckoutAction(): Promise<void> {
  let url: string;
  try {
    const { tenant, membership, userId } = await getCurrentTenant();
    requireRole(membership, BILLING_ROLES, "subscribe the firm");
    ({ url } = await startCheckout({ tenantId: tenant.id, tenantName: tenant.name, actorUserId: userId, origin: await currentOrigin() }));
  } catch (err) {
    if (err instanceof BillingRequestError || err instanceof BillingNotConfiguredError || err instanceof ForbiddenRoleError) {
      errorRedirect(err.message);
    }
    throw err;
  }
  redirect(url);
}

export async function openBillingPortalAction(): Promise<void> {
  let url: string;
  try {
    const { tenant, membership, userId } = await getCurrentTenant();
    requireRole(membership, BILLING_ROLES, "manage the firm's billing");
    ({ url } = await openBillingPortal({ tenantId: tenant.id, actorUserId: userId, origin: await currentOrigin() }));
  } catch (err) {
    if (err instanceof BillingRequestError || err instanceof BillingNotConfiguredError || err instanceof ForbiddenRoleError) {
      errorRedirect(err.message);
    }
    throw err;
  }
  redirect(url);
}
