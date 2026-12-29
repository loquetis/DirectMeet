export const APP_NAME = 'DirectMeet';
export const APP_VERSION = '1.0.3';
export const WS_MAX_PAYLOAD_PREJOIN_BYTES = 8 * 1024;
// Relay chunks are 64 KiB of file bytes, about 88 KiB after base64, plus JSON framing.
// 256 KiB leaves room for that frame without accepting multi-megabyte messages.
export const WS_MAX_PAYLOAD_JOINED_BYTES = 256 * 1024;
export const MAX_PENDING_GUESTS = 24;
export const MAX_CONNECTIONS_PER_IP = 6;
export const JOIN_TIMEOUT_MS = 20_000;
export const MAX_MESSAGES_PER_SECOND = 40;
export const MAX_JOINS_PER_MINUTE = 8;
export const MAX_CONCURRENT_TRANSFERS_PER_GUEST = 2;
export const PROTOCOL_SCHEME = 'directmeet';
export const DEFAULT_SIGNALING_PORT = 47821;
export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_DISPLAY_NAME_LENGTH = 32;
export const MAX_CHAT_LENGTH = 2000;
export const CHAT_FILE_CHUNK_BYTES = 128 * 1024;
export const CHAT_FILE_RELAY_CHUNK_BYTES = 64 * 1024;
export const CHAT_FILE_BUFFERED_AMOUNT_HIGH = 1024 * 1024;
export const CHAT_FILE_BUFFERED_AMOUNT_LOW = 256 * 1024;
export const CHAT_FILE_RELAY_WINDOW = 8;
export const MAX_CHAT_FILE_NAME_LENGTH = 180;
export const MAX_PARTICIPANTS = 12;
export const CERT_COMMON_NAME = 'DirectMeet Session';
export const PUBLIC_IP_TIMEOUT_MS = 4000;
