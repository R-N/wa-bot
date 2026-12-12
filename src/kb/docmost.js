// Docmost through its internal REST API (the one its own web app calls). The free edition has no API keys,
// so the bot signs in as a normal user. These routes are undocumented: pin the Docmost version and test
// before upgrading. Written against Docmost v0.98.0.

const PUBLIC_LABEL = 'public';
// The request form link lives in the page body, since labels cannot hold URLs:
// "Link form request: https://..." (on the same line or the next one).
const REQUEST_LINK = /form request[^\n]*\n?[^\n]*?(https?:\/\/[^\s)>\]]+)/i;

export class DocmostClient {
  constructor({ serverUrl, email, password, spaceId }) {
    this.serverUrl = serverUrl;
    this.email = email;
    this.password = password;
    this.spaceId = spaceId;
    this.token = null;
  }

  async ensureLogin() {
    if (this.token) return;
    const res = await fetch(`${this.serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: this.email, password: this.password }),
    });
    if (!res.ok) throw new Error(`Docmost login failed with status ${res.status}`);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('authToken='));
    if (!cookie) throw new Error('Docmost login returned no authToken (MFA or SSO enforced for this account?)');
    this.token = cookie.slice('authToken='.length).split(';')[0];
  }

  async post(path, body, retried = false) {
    await this.ensureLogin();
    const res = await fetch(`${this.serverUrl}/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: JSON.stringify(body),
    });
    // The token expires (90 days by default): sign in again once.
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.post(path, body, true);
    }
    if (!res.ok) throw Object.assign(new Error(`Docmost ${path} failed with status ${res.status}`), { status: res.status });
    return (await res.json()).data;
  }

  async paginate(path, body) {
    const items = [];
    let cursor;
    do {
      const page = await this.post(path, { ...body, limit: 100, cursor });
      items.push(...page.items);
      cursor = page.meta.nextCursor;
    } while (cursor);
    return items;
  }

  async labels(pageId) {
    return (await this.paginate('/pages/labels', { pageId })).map(({ name }) => name);
  }

  // Every page of the space; its search phrases are the title plus each label except `public`
  // (labels cannot hold spaces, so hyphens and underscores read as spaces).
  async listDocs() {
    const pages = await this.paginate('/pages/recent', { spaceId: this.spaceId });
    return Promise.all(pages.map(async ({ id, title }) => {
      const labels = (await this.labels(id)).filter((name) => name !== PUBLIC_LABEL);
      return { id, keys: [title, ...labels.map((name) => name.replace(/[-_]/g, ' '))].filter(Boolean) };
    }));
  }

  async getDocument(pageId) {
    const page = await this.post('/pages/info', { pageId, format: 'markdown' });
    const content = page.content || '';
    return {
      content,
      metadata: {
        id: page.id,
        title: page.title,
        url: `${this.serverUrl}/p/${page.slugId}`,
        public: (await this.labels(page.id)).includes(PUBLIC_LABEL),
        request: content.match(REQUEST_LINK)?.[1],
      },
    };
  }
}
