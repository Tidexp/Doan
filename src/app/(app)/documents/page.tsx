import DocumentsClient from "./documents-client";

export default function DocumentsPage() {
  const { AUTH_GOOGLE_ID, NEXT_PUBLIC_GOOGLE_DRIVE_API_KEY, NEXT_PUBLIC_GOOGLE_DRIVE_APP_ID } =
    process.env;
  const googleDriveConfig =
    AUTH_GOOGLE_ID &&
    NEXT_PUBLIC_GOOGLE_DRIVE_API_KEY &&
    NEXT_PUBLIC_GOOGLE_DRIVE_APP_ID
      ? {
          clientId: AUTH_GOOGLE_ID,
          apiKey: NEXT_PUBLIC_GOOGLE_DRIVE_API_KEY,
          appId: NEXT_PUBLIC_GOOGLE_DRIVE_APP_ID,
        }
      : null;

  return <DocumentsClient googleDriveConfig={googleDriveConfig} />;
}
