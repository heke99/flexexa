type QuotaLimits = {namespace: string; clientLimit: number; globalLimit: number};
type ConnectionOptions = {host: string; port: number; username: string; password: string};
export function quotaLimits(env: NodeJS.ProcessEnv): QuotaLimits | null;
export function isQuotaIdentity(value: unknown): value is string;
export function isQuotaRetry(value: unknown): value is number;
export function configuredValkeyUrl(value: string | undefined): URL | null;
export function createQuotaStore(limits: QuotaLimits, connectionOptions: () => ConnectionOptions | Promise<ConnectionOptions>):
 (identity: string) => Promise<unknown>;
export function valkeyPasswordOptions(url: URL): ConnectionOptions;
