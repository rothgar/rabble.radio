// tests/components/stage-invite-entry.test.tsx

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StageInviteEntry } from '@/components/StageInviteEntry';
import type { AudienceMember } from '@/components/AudienceBubbles';

afterEach(() => {
  cleanup();
});

const audience: AudienceMember[] = [
  { identity: 'did:plc:alice', name: 'Alice', handle: 'alice.bsky.social', avatarUrl: null, handRaised: false },
  { identity: 'did:plc:bob', name: 'Bob', handle: 'bob.bsky.social', avatarUrl: null, handRaised: true },
];

describe('<StageInviteEntry />', () => {
  it('opens a dialog listing the audience to invite', () => {
    render(<StageInviteEntry audience={audience} invitedSet={new Set()} onInvite={vi.fn()} />);
    expect(screen.queryByTestId('stage-invite-dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    expect(screen.getByTestId('stage-invite-option-did:plc:alice')).toHaveTextContent('Alice');
    expect(screen.getByTestId('stage-invite-option-did:plc:bob')).toHaveTextContent('Bob');
  });

  it('gives the search input an accessible name', () => {
    render(<StageInviteEntry audience={audience} invitedSet={new Set()} onInvite={vi.fn()} />);
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    expect(screen.getByRole('textbox', { name: 'Search listeners' })).toBe(
      screen.getByTestId('stage-invite-search')
    );
  });

  it('filters the list as the host types a search', () => {
    render(<StageInviteEntry audience={audience} invitedSet={new Set()} onInvite={vi.fn()} />);
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    fireEvent.change(screen.getByTestId('stage-invite-search'), { target: { value: 'ali' } });
    expect(screen.getByTestId('stage-invite-option-did:plc:alice')).toBeInTheDocument();
    expect(screen.queryByTestId('stage-invite-option-did:plc:bob')).toBeNull();
  });

  it('shows a no-matches message when the search has no results', () => {
    render(<StageInviteEntry audience={audience} invitedSet={new Set()} onInvite={vi.fn()} />);
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    fireEvent.change(screen.getByTestId('stage-invite-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('stage-invite-empty')).toHaveTextContent('No listeners match that search.');
  });

  it('shows a no-listeners message when the audience is empty', () => {
    render(<StageInviteEntry audience={[]} invitedSet={new Set()} onInvite={vi.fn()} />);
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    expect(screen.getByTestId('stage-invite-empty')).toHaveTextContent('No listeners yet.');
  });

  it('shows an all-invited message, not "no listeners", when everyone already has an invite', () => {
    render(
      <StageInviteEntry
        audience={audience}
        invitedSet={new Set(['did:plc:alice', 'did:plc:bob'])}
        onInvite={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    expect(screen.getByTestId('stage-invite-empty')).toHaveTextContent("Everyone's already invited.");
  });

  it('excludes already-invited listeners from the list', () => {
    render(
      <StageInviteEntry
        audience={audience}
        invitedSet={new Set(['did:plc:alice'])}
        onInvite={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    expect(screen.queryByTestId('stage-invite-option-did:plc:alice')).toBeNull();
    expect(screen.getByTestId('stage-invite-option-did:plc:bob')).toBeInTheDocument();
  });

  it('invites the chosen listener and closes the dialog', () => {
    const onInvite = vi.fn();
    render(<StageInviteEntry audience={audience} invitedSet={new Set()} onInvite={onInvite} />);
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    fireEvent.click(screen.getByTestId('stage-invite-option-did:plc:bob'));
    expect(onInvite).toHaveBeenCalledWith('did:plc:bob');
    expect(screen.queryByTestId('stage-invite-dialog')).toBeNull();
  });

  it('closes the dialog on a backdrop click', () => {
    render(<StageInviteEntry audience={audience} invitedSet={new Set()} onInvite={vi.fn()} />);
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    expect(screen.getByTestId('stage-invite-dialog')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('stage-invite-dialog-backdrop'));
    expect(screen.queryByTestId('stage-invite-dialog')).toBeNull();
  });

  it('closes the dialog on Escape', () => {
    render(<StageInviteEntry audience={audience} invitedSet={new Set()} onInvite={vi.fn()} />);
    fireEvent.click(screen.getByTestId('stage-invite-trigger'));
    expect(screen.getByTestId('stage-invite-dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('stage-invite-dialog')).toBeNull();
  });
});
