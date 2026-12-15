export function toCloudflarePattern(source: string): string
export function toCloudflareHeaders(vercel: {
  headers?: { source: string; headers: { key: string; value: string }[] }[]
}): string
