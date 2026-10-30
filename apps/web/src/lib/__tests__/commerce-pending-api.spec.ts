import { coreGet } from '../core-http';
import {
  fetchCommercePendingDecisions,
  fetchCommercePendingDecisionsCount,
} from '../commerce-pending-api';

jest.mock('../core-http', () => ({
  ...jest.requireActual('../core-http'),
  coreGet: jest.fn(),
}));

const getMock = coreGet as jest.MockedFunction<typeof coreGet>;

afterEach(() => {
  jest.clearAllMocks();
});

const page = (total: number, pageSize = 20) => ({ items: [], page: 1, pageSize, total });

/**
 * The pending-inbox client's wire contract: the exact route, the paged defaults the
 * tasks screen relies on, the count-only read the dashboard consumes, and the
 * identity-free request shape (the session is the actor; the client never sends one).
 */
describe('commerce-pending-api — request shape', () => {
  it('reads one page of the session inbox with the exact route and default window', async () => {
    getMock.mockResolvedValue(page(0));

    await fetchCommercePendingDecisions();

    expect(getMock).toHaveBeenCalledWith('/commerce/pending-decisions?page=1&pageSize=20');
  });

  it('forwards an explicit page window untouched', async () => {
    getMock.mockResolvedValue(page(45));

    await fetchCommercePendingDecisions({ page: 3, pageSize: 50 });

    expect(getMock).toHaveBeenCalledWith('/commerce/pending-decisions?page=3&pageSize=50');
  });

  it('answers the count-only read with the server total', async () => {
    getMock.mockResolvedValue(page(7, 1));

    await expect(fetchCommercePendingDecisionsCount()).resolves.toBe(7);

    expect(getMock).toHaveBeenCalledWith('/commerce/pending-decisions?pageSize=1');
  });

  it('never sends an identity parameter — the session is the actor', async () => {
    getMock.mockResolvedValue(page(0));

    await fetchCommercePendingDecisions({ page: 2, pageSize: 20 });

    const path = getMock.mock.calls[0][0];
    expect(path).not.toContain('userId');
    expect(path).not.toContain('tenantId');
  });

  it('propagates the transport failure untouched so the view can offer a retry', async () => {
    getMock.mockRejectedValue(new Error('شبکه قطع شد'));

    await expect(fetchCommercePendingDecisions()).rejects.toThrow('شبکه قطع شد');
  });
});