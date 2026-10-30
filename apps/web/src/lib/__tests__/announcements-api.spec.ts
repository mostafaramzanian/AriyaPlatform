import { getAnnouncementsUnreadCount, listAnnouncements, type Announcement } from '../announcements-api';
import { coreGet } from '../core-http';

/**
 * Phase 7.23 / D-722-2 (option (a), the owner's ruling): the announcements unread AGGREGATE,
 * client side.
 *
 * The contract under test is deliberately narrow - ONE caller-scoped read with no parameter of
 * any kind. There is no argument through which a recipient, a tenant or a page window could be
 * passed, which is what makes it structurally impossible for this client to ask for somebody
 * else's count, and what separates it from the page-local arithmetic it replaced: ten rows
 * cannot answer "how many are unread".
 */

jest.mock('../core-http', () => ({
  ...jest.requireActual('../core-http'),
  coreGet: jest.fn(),
  corePost: jest.fn(),
  corePatch: jest.fn(),
  corePostForm: jest.fn(),
}));

const coreGetMock = coreGet as jest.MockedFunction<typeof coreGet>;

function announcement(overrides: Partial<Announcement> = {}): Announcement {
  return {
    id: 'a1',
    title: 'Announcement',
    body: 'Body',
    status: 'PUBLISHED',
    publisherName: null,
    startsAt: null,
    endsAt: null,
    publishedAt: '2026-10-01T00:00:00.000Z',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    version: 1,
    audienceMode: 'ALL',
    readAt: null,
    ...overrides,
  };
}

afterEach(() => {
  jest.clearAllMocks();
});

describe('getAnnouncementsUnreadCount', () => {
  it('reads the caller-scoped aggregate through the literal path, with no parameter at all', async () => {
    coreGetMock.mockResolvedValue({ count: 7 });

    await expect(getAnnouncementsUnreadCount()).resolves.toEqual({ count: 7 });

    // The whole path and nothing appended to it: there is no recipient, tenant, page or status
    // to smuggle, because the function takes no argument.
    expect(coreGetMock).toHaveBeenCalledWith('/announcements/unread-count');
    expect(coreGetMock).toHaveBeenCalledTimes(1);
  });

  it('propagates a failed read, so the caller keeps its own failure policy', async () => {
    coreGetMock.mockRejectedValue(new Error('offline'));

    // Deliberately NOT swallowed here: the chip that renders this number decides what a failure
    // looks like (no chip), and a helper that returned 0 on failure would report a measurement
    // it never made.
    await expect(getAnnouncementsUnreadCount()).rejects.toThrow('offline');
  });
});

describe('listAnnouncements', () => {
  it('still reads page one of the caller feed', async () => {
    coreGetMock.mockResolvedValue({ items: [announcement()], total: 1, page: 1, pageSize: 10 });

    const page = await listAnnouncements();

    expect(coreGetMock).toHaveBeenCalledWith('/announcements?page=1&pageSize=10');
    expect(page.items).toHaveLength(1);
  });

  it('keeps the management register on its own path', async () => {
    coreGetMock.mockResolvedValue({ items: [], total: 0, page: 2, pageSize: 10 });

    await listAnnouncements(2, true);

    expect(coreGetMock).toHaveBeenCalledWith('/announcements/management?page=2&pageSize=10');
  });
});
