import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MyMissionSection } from '../MyMissionSection';
import { fetchMissionOptionGroups, submitMyHrMissionRequest } from '@/lib/hr-mission-api';
import { missionOptionGroup, missionRequest } from './hr-fixtures';

/**
 * PHASE 7.5 — ONE ROW PER REQUEST IN «مأموریت‌های من».
 *
 * THE DEFECT THIS FILE PINS DOWN
 * -----------------------------
 * The section keeps the row a submit returned as a LOCAL ECHO (`created`) so it appears before the
 * parent's next read, and it concatenated that echo with the server's own list. As soon as the parent
 * re-read the list — which the realtime `request.created` frame and every manual refresh cause — the
 * same request was drawn TWICE: once from the echo, once from the server. The echo carried the status
 * the submit returned (`IN_APPROVAL`) while the server's copy carried the authoritative one, so the
 * table could show one request under two different statuses at the same time.
 *
 * The fix drops an echo whose `id` the newest read already carries. The tests below state both halves
 * of that claim: exactly ONE row once the read catches up (and the SERVER's copy is the one left), and
 * NO LOST ROW while the read has not caught up.
 */

jest.mock('@/lib/hr-mission-api', () => ({
  ...jest.requireActual('@/lib/hr-mission-api'),
  fetchMissionOptionGroups: jest.fn(),
  submitMyHrMissionRequest: jest.fn(),
}));

/**
 * THE DATE CONTROL IS REPLACED BY A PLAIN TEXT FIELD, DELIBERATELY.
 *
 * `JalaliDateInput` is a jalali picker with its own typing behaviour and its own spec; what this file
 * needs from it is the CONTRACT the form depends on — `value` in, `onChange` out — not the calendar.
 */
jest.mock('@/components/ui/jalali-date-input', () => ({
  JalaliDateInput: ({
    value,
    onChange,
    ...rest
  }: {
    value: string;
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  }) => (
    <input
      {...rest}
      value={value}
      onChange={(event) => onChange({ target: { value: event.target.value } } as never)}
    />
  ),
}));

const groupsMock = jest.mocked(fetchMissionOptionGroups);
const submitMock = jest.mocked(submitMyHrMissionRequest);

/** Opens the form, fills it completely, and submits it — the product's own path to a new request. */
async function submitOneRequest() {
  await userEvent.click(screen.getByTestId('hr-my-mission-new-toggle'));

  await userEvent.selectOptions(
    await screen.findByTestId('hr-my-mission-opt-DURATION'),
    'opt-daily'
  );
  fireEvent.change(screen.getByTestId('hr-my-mission-from'), { target: { value: '2026-09-18' } });
  fireEvent.change(screen.getByTestId('hr-my-mission-to'), { target: { value: '2026-09-18' } });

  await userEvent.click(screen.getByTestId('hr-my-mission-submit'));

  // The echo is on screen before anything re-reads the list — that is what it is for.
  await screen.findByTestId('hr-my-mission-success');
}

describe('MyMissionSection — the local echo and the read are one row set', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    groupsMock.mockResolvedValue({
      items: [missionOptionGroup()],
      total: 1,
      page: 1,
      pageSize: 50,
    });
  });

  it('draws the submitted request ONCE, with the SERVER row left on screen', async () => {
    const echo = missionRequest({ id: 'mis-echo', status: 'IN_APPROVAL' });
    const read = missionRequest({ id: 'mis-echo', status: 'APPROVED' });
    submitMock.mockResolvedValue(echo);

    const { rerender } = render(<MyMissionSection items={[]} loading={false} error={null} />);
    await submitOneRequest();

    // Scoped to the ROW: «در گردش تأیید» is also a summary-card label, so a document-wide query could
    // not tell a row's status from the card above it.
    const row = () => screen.getByTestId('hr-my-mission-row-mis-echo');
    expect(screen.getAllByTestId('hr-my-mission-row-mis-echo')).toHaveLength(1);
    expect(within(row()).getByText('در گردش تأیید')).toBeInTheDocument();

    // The parent's read now carries the same request, decided. Before the fix this rendered TWO rows
    // for `mis-echo` — the echo's `IN_APPROVAL` beside the server's `APPROVED`.
    rerender(<MyMissionSection items={[read]} loading={false} error={null} />);

    expect(screen.getAllByTestId('hr-my-mission-row-mis-echo')).toHaveLength(1);
    expect(within(row()).getByText('تأیید‌شده')).toBeInTheDocument();
    expect(within(row()).queryByText('در گردش تأیید')).not.toBeInTheDocument();
  });

  it('keeps the echo of a request the read does not carry, and never merges two different ones', async () => {
    submitMock.mockResolvedValue(missionRequest({ id: 'mis-echo', status: 'IN_APPROVAL' }));

    const { rerender } = render(<MyMissionSection items={[]} loading={false} error={null} />);
    await submitOneRequest();

    // A read that paged past the echo (or filtered it out) must not lose it: one row each, no merge.
    rerender(
      <MyMissionSection
        items={[missionRequest({ id: 'mis-earlier', status: 'REJECTED' })]}
        loading={false}
        error={null}
      />
    );

    expect(screen.getAllByTestId('hr-my-mission-row-mis-echo')).toHaveLength(1);
    expect(screen.getAllByTestId('hr-my-mission-row-mis-earlier')).toHaveLength(1);
  });

  it('sends only the request’s own fields, and only the groups the form offered', async () => {
    submitMock.mockResolvedValue(missionRequest({ id: 'mis-echo' }));

    render(<MyMissionSection items={[]} loading={false} error={null} />);
    await submitOneRequest();

    const sent = submitMock.mock.calls[0][0];
    expect(sent).toEqual({
      startDate: '2026-09-18',
      endDate: '2026-09-18',
      destination: undefined,
      description: undefined,
      selections: [{ optionGroupId: 'grp-duration', missionOptionId: 'opt-daily' }],
    });
    // No identity fields — the server resolves the employee from the caller's own session.
    for (const field of ['employeeId', 'userId', 'tenantId']) {
      expect(sent).not.toHaveProperty(field);
    }
  });

  it('opens no form when the catalogue cannot be read, and says why', async () => {
    groupsMock.mockRejectedValue(new Error('boom'));

    render(<MyMissionSection items={[]} loading={false} error={null} />);
    await userEvent.click(screen.getByTestId('hr-my-mission-new-toggle'));

    expect(await screen.findByTestId('hr-my-mission-error')).toBeInTheDocument();
    expect(submitMock).not.toHaveBeenCalled();
  });
});
