// tests/components/tip-host-button.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TipHostButton } from '@/components/TipHostButton';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TipHostButton', () => {
  it('opens the dialog with a default preset amount selected', () => {
    render(<TipHostButton hostDid="did:h" hostName="Host" returnPath="/show/sp1" />);
    fireEvent.click(screen.getByTestId('tip-host-button'));
    expect(screen.getByTestId('tip-dialog')).toBeTruthy();
    expect(screen.getByTestId('tip-preset-5')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('tip-send')).toHaveTextContent('Tip $5');
  });

  it('starts a Checkout session for the chosen preset and redirects to it', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ url: 'https://checkout.stripe.com/pay/cs_1' }),
    });
    const original = window.location;
    // happy-dom's window.location isn't configurable directly; replace it wholesale.
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, href: '' } });

    render(<TipHostButton hostDid="did:h" hostName="Host" returnPath="/show/sp1" spaceId="sp1" />);
    fireEvent.click(screen.getByTestId('tip-host-button'));
    fireEvent.click(screen.getByTestId('tip-preset-10'));
    fireEvent.click(screen.getByTestId('tip-send'));

    await waitFor(() => expect(window.location.href).toBe('https://checkout.stripe.com/pay/cs_1'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/hosts/did%3Ah/tip');
    expect(JSON.parse(String(init.body))).toEqual({ amountCents: 1000, spaceId: 'sp1', returnPath: '/show/sp1' });

    Object.defineProperty(window, 'location', { configurable: true, value: original });
  });

  it('uses a custom amount over the preset once typed', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ url: 'https://checkout/cs_2' }) });
    render(<TipHostButton hostDid="did:h" hostName="Host" returnPath="/show/sp1" />);
    fireEvent.click(screen.getByTestId('tip-host-button'));
    fireEvent.change(screen.getByTestId('tip-amount-custom'), { target: { value: '42' } });
    expect(screen.getByTestId('tip-preset-5')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('tip-send')).toHaveTextContent('Tip $42');
    fireEvent.click(screen.getByTestId('tip-send'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).amountCents).toBe(4200);
  });

  it('disables sending for an amount outside the allowed range', () => {
    render(<TipHostButton hostDid="did:h" hostName="Host" returnPath="/show/sp1" />);
    fireEvent.click(screen.getByTestId('tip-host-button'));
    fireEvent.change(screen.getByTestId('tip-amount-custom'), { target: { value: '0.5' } });
    expect(screen.getByTestId('tip-send')).toBeDisabled();
  });

  it('shows the server error message when starting the tip fails', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: 'tips_disabled', message: 'Tipping is not set up yet.' }),
    });
    render(<TipHostButton hostDid="did:h" hostName="Host" returnPath="/show/sp1" />);
    fireEvent.click(screen.getByTestId('tip-host-button'));
    fireEvent.click(screen.getByTestId('tip-send'));
    await waitFor(() => expect(screen.getByTestId('tip-error')).toHaveTextContent('Tipping is not set up yet.'));
  });

  it('closes on cancel without sending', () => {
    render(<TipHostButton hostDid="did:h" hostName="Host" returnPath="/show/sp1" />);
    fireEvent.click(screen.getByTestId('tip-host-button'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.queryByTestId('tip-dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
