/**
 * Single request-body ceiling shared by every parser path (JSON, urlencoded,
 * and the testnet identity proxy's raw body reader).
 */
export const BODY_LIMIT_BYTES = 64 * 1024;
