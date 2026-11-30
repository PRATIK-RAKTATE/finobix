/**
 * A module that stores per-user data plugs into account export and deletion
 * (`GET /v1/me/export`, `DELETE /v1/me`) by implementing this.
 */
export interface UserDataProvider {
  /** Client-safe copies of the user's records, merged into the export's `data`. */
  export(userId: string): Promise<Record<string, unknown>>;
  /** Permanently removes everything the module stores for the user. */
  delete(userId: string): Promise<void>;
}
