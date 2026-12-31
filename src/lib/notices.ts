import {
  resolveGallerySectionLabel,
  type GallerySectionLabel,
} from "./studio";

const ERRORS: Record<string, string> = {
  invalid_credentials: "Incorrect email or password.",
  rate_limited: "Too many attempts. Please wait a few minutes and try again.",
  signup_closed:
    "Sign-up is locked to the studio owner on this deployment.",
  signup_failed:
    "Could not create your account. Check your email and use an 8+ character password.",
  unauthorized_studio:
    "Your account is not authorized to access this studio deployment.",
  demo_disabled: "Demo login is not enabled on this deployment.",
  demo_login_failed: "Could not start the demo session. Please try again.",
  invalid_settings: "Please check your studio settings and try again.",
  invalid_logo_url: "Studio logo URL must be a valid public https:// URL.",
  invalid_webhook_url: "CRM webhook URL must be a valid public https:// URL.",
  invalid_activity_webhook_url:
    "CRM activity webhook URL must be a valid public https:// URL.",
  invalid_blog_media_url:
    "Default blog media base URL must be a valid public https:// URL.",
  invalid_deploy_hook_url:
    "Website deploy hook URL must be a valid public https:// URL.",
  deploy_hook_not_configured:
    "Configure a website deploy hook URL in Studio & Branding first.",
  deploy_hook_failed:
    "Could not trigger the website deploy hook. Check the URL in Settings and try again.",
  invalid_timezone: "Please choose a valid IANA timezone (e.g. America/Denver).",
  invalid_gallery: "Please check the gallery fields and try again.",
  gallery_not_found: "Gallery not found.",
  demo_readonly:
    "Demo mode is read-only for studio edits, uploads, deletions, photo hiding, delivery emails, and external CRM webhooks.",
  crm_not_configured:
    "Configure your photographer-crm webhook URL and secret in Studio & Branding first.",
  crm_missing_match:
    "Add a Client Email or CRM Job ID on this gallery so photographer-crm can match the job.",
  crm_delivery_failed: "Could not deliver gallery to photographer-crm.",
  email_missing_recipient:
    "Add a valid client email, or enter a recipient address, before sending the gallery.",
  email_delivery_failed:
    "Could not send the gallery delivery email. Check email settings and try again.",
  client_link_unavailable:
    "This gallery still has an older Client Link that cannot be shown. Rotate the Client Link once to recover it.",
  invalid_lifecycle_action: "Unknown archival action. Please try again.",
  invalid_story: "Please check your blog story details and try again.",
  story_not_found: "Blog story not found.",
};

const NOTICES: Record<string, string> = {
  signed_out: "You have been signed out.",
  settings_saved: "Studio settings and branding saved.",
  gallery_created: "Gallery created. Drop your photos or folders below to upload.",
  gallery_saved: "Gallery settings updated.",
  gallery_deleted: "Gallery deleted.",
  gallery_archived:
    "Gallery archived and R2 photo objects transitioned to Infrequent Access.",
  gallery_archived_r2_skipped:
    "Gallery marked archived (R2 S3 credentials are not configured, so object storage-class copy was skipped).",
  gallery_restored:
    "Gallery restored to Active, extended by 1 year, and storage class restored to Standard.",
  gallery_restored_r2_skipped:
    "Gallery restored to Active and extended by 1 year (R2 S3 credentials are not configured, so object storage-class copy was skipped).",
  client_link_rotated:
    "New private Client Link generated. The previous link no longer works.",
  crm_delivered: "Gallery delivered to photographer-crm client portal.",
  gallery_emailed: "Gallery delivery email sent to the client.",
  cover_focal_saved: "Cover focal point saved.",
  scene_added: "Folder added.",
  scene_updated: "Folder updated.",
  scene_deleted: "Folder deleted.",
  scene_reordered: "Folders reordered.",
  photos_sorted: "Gallery photo order saved.",
  photos_moved: "Selected photos updated.",
  photos_deleted: "Selected photos deleted.",
  photos_favorited: "Selected photos added to favorites.",
  photos_unfavorited: "Selected photos removed from favorites.",
  story_created: "Blog story draft created. Pick photos from the gallery drawer to auto-build your layout.",
  story_saved: "Blog story saved.",
  story_deleted: "Blog story deleted.",
  site_rebuild_triggered: "Website rebuild deploy hook triggered.",
};

export function resolveError(code: string | null): string | null {
  if (!code) return null;
  return ERRORS[code] ?? "Something went wrong. Please try again.";
}

export function resolveNotice(
  code: string | null,
  sectionLabel?: GallerySectionLabel,
): string | null {
  if (!code) return null;
  const label = sectionLabel ?? resolveGallerySectionLabel();
  if (code === "scene_added") return `${label.singular} added.`;
  if (code === "scene_updated") return `${label.singular} updated.`;
  if (code === "scene_deleted") return `${label.singular} deleted.`;
  if (code === "scene_reordered") return `${label.plural} reordered.`;
  if (code === "photos_moved") {
    return `Selected photos moved to ${label.singularLower}.`;
  }
  return NOTICES[code] ?? null;
}
