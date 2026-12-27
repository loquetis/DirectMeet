/// <reference types="vite/client" />

import type { DirectMeetApi } from '../shared/ipc';

declare global {
  interface Window {
    directmeet: DirectMeetApi;
  }
}

export {};
