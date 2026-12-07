declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    INITIAL_ADMIN_EMAIL?: string;
    YOUTUBE_API_KEY?: string;
    YOUTUBE_EVALUATOR_ANALYTICS_APPROVED?: string;
    DEEPSEEK_API_KEY?: string;
    DEEPSEEK_MODEL?: string;
    PROVIDER_CREDENTIALS_KEY?: string;
    NOXINFLUENCER_API_KEY?: string;
    GMAIL_CLIENT_ID?: string;
    GMAIL_CLIENT_SECRET?: string;
    GMAIL_REDIRECT_URI?: string;
    FEISHU_APP_ID?: string;
    FEISHU_APP_SECRET?: string;
    FEISHU_REDIRECT_URI?: string;
    FEISHU_DOMAIN?: string;
    MAIL_ENCRYPTION_KEY?: string;
  }
}
