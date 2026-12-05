import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PassportStrategy } from "@nestjs/passport";
import { Strategy, VerifyCallback } from "passport-google-oauth20";
import { googleCallbackUrl, resolveServiceUrls } from "../../../../shared/app-config";
import { AuthService, GoogleProfile } from "../../services/auth/auth.service";

export interface GoogleOAuthOptions {
  clientID: string;
  clientSecret: string;
  callbackURL: string;
}

/** Marker for a verified Google credential with no identity yet — the claim UI takes over. */
export interface PendingGoogleClaim {
  claimProfile: GoogleProfile;
}

export function isPendingGoogleClaim(user: unknown): user is PendingGoogleClaim {
  return typeof user === "object" && user !== null && "claimProfile" in user;
}

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, "google") {
  constructor(options: GoogleOAuthOptions, private readonly authService: AuthService) {
    super({
      clientID: options.clientID,
      clientSecret: options.clientSecret,
      callbackURL: options.callbackURL,
      scope: ["profile", "email"],
      passReqToCallback: true,
    });
  }

  // Force the Google account chooser on every sign-in (the OAuth2 base passes the
  // per-request options to authorizationParams, not the constructor config).
  authorizationParams(): Record<string, string> {
    return { prompt: "select_account" };
  }

  async validate(req: unknown, accessToken: string, refreshToken: string, profile: GoogleProfile, done: VerifyCallback): Promise<void> {
    try {
      // Returning credential → session as usual. Else reconcile by the verified
      // Google email to an existing identity (one email = one PID) so the same
      // person who claimed via email-OTP isn't sent to the picker. New
      // credentials defer to the claim screen — handles are only ever chosen there.
      const identity =
        (await this.authService.findGoogleIdentity(profile.id)) ??
        ((profile.emails?.[0]?.verified === true && profile.emails[0].value)
          ? await this.authService.findIdentityByEmail(profile.emails[0].value)
          : null);
      if (identity) {
        done(null, identity);
        return;
      }
      done(null, { claimProfile: profile });
    } catch (err) {
      done(err as Error);
    }
  }
}

export const GOOGLE_OAUTH_OPTIONS = Symbol("GOOGLE_OAUTH_OPTIONS");

export function googleOAuthOptionsFactory(config: ConfigService): GoogleOAuthOptions | null {
  // One identical key set in every environment (local/test/prod) — only the
  // values differ per env. No _DEV/_PROD suffix variants.
  // Callback is derived from API_URL (ANT-184/193): <API_URL>/v1/auth/google/callback.
  // API_DOMAIN still reads as a deprecated cutover fallback. An explicit
  // GOOGLE_CALLBACK_URL still wins when set (dual-serve edge), but examples
  // no longer carry it — set API_URL instead.
  const clientID = config.get<string>("GOOGLE_CLIENT_ID", "");
  const clientSecret = config.get<string>("GOOGLE_CLIENT_SECRET", "");
  if (!clientID || !clientSecret) return null;
  const apiDomain = resolveServiceUrls((key, def) => config.get(key, def)).apiUrl;
  const override = config.get<string>("GOOGLE_CALLBACK_URL", "");
  const callbackURL = override ? override : googleCallbackUrl(apiDomain);
  return { clientID, clientSecret, callbackURL };
}
