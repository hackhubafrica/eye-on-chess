import api from "./api";

let csrfToken: string | null = null;

export async function fetchWebAdminCsrfToken() {
  const { data } = await api.get<{ token: string }>("/api/v1/admin/csrf");
  csrfToken = data.token;
  return csrfToken;
}

export async function adminWebRequest<T = unknown>(
  method: "get" | "post" | "put" | "patch" | "delete",
  url: string,
  body?: unknown
): Promise<T> {
  if (method !== "get" && !csrfToken) {
    await fetchWebAdminCsrfToken();
  }

  const headers: Record<string, string> = {};
  if (method !== "get" && csrfToken) {
    headers["x-csrf-token"] = csrfToken;
  }

  try {
    const { data } = await api.request<T>({
      method,
      url,
      data: body,
      headers,
    });
    return data;
  } catch (err: unknown) {
    const status = (err as { response?: { status?: number } }).response?.status;
    if (method !== "get" && status === 403) {
      await fetchWebAdminCsrfToken();
      const { data } = await api.request<T>({
        method,
        url,
        data: body,
        headers: { "x-csrf-token": csrfToken! },
      });
      return data;
    }
    throw err;
  }
}
