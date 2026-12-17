import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ClueProvider } from 'lib/hooks/ClueProvider';
import { useContextSelector } from 'use-context-selector';
import { CluePopupContext } from './CluePopupContext';

const selector = { type: 'ip', value: '1.2.3.4' };

const PopupControls = ({ onClose }: { onClose?: () => void }) => {
  const popup = useContextSelector(CluePopupContext, context => context);
  if (!popup) throw new Error('CluePopupProvider is required');

  return (
    <>
      <button
        onClick={event =>
          popup.showInfo('details', event.currentTarget, selector, {
            onClose,
            popoverProps: { transitionDuration: 300 }
          })
        }
      >
        Show details
      </button>
      <button
        onClick={event => popup.showInfo('opinion', event.currentTarget, selector, { content: 'Preview content' })}
      >
        Show preview
      </button>
      <button onClick={() => popup.closeInfo('opinion', selector)}>Hide preview</button>
      <button onClick={() => popup.closeInfo('opinion', { type: 'ip', value: 'other' })}>Hide another preview</button>
    </>
  );
};

const renderPopup = (onClose?: () => void) =>
  render(
    <ClueProvider database={null} enabled={false} skipConfigCall>
      <PopupControls onClose={onClose} />
    </ClueProvider>
  );

describe('popup lifecycle', () => {
  it('lets the details popover finish its exit transition when closed', async () => {
    renderPopup();
    fireEvent.click(screen.getByText('Show details'));
    const popover = await screen.findByRole('presentation');

    fireEvent.keyDown(popover, { key: 'Escape' });
    expect(popover).toBeInTheDocument();
    await waitFor(() => expect(popover).not.toBeInTheDocument());
  });

  it('opens and closes a preview only for its matching selector', async () => {
    renderPopup();
    fireEvent.click(screen.getByText('Show preview'));
    expect(await screen.findByText('Preview content')).toBeVisible();

    fireEvent.click(screen.getByText('Hide another preview'));
    expect(screen.getByText('Preview content')).toBeVisible();

    fireEvent.click(screen.getByText('Hide preview'));
    expect(screen.getByText('Preview content')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Preview content')).not.toBeInTheDocument());

    fireEvent.click(screen.getByText('Show preview'));
    expect(await screen.findByText('Preview content')).toBeVisible();
  });

  it('calls the supplied close callback without closing the details popover', async () => {
    const onClose = vi.fn();
    renderPopup(onClose);
    fireEvent.click(screen.getByText('Show details'));
    const popover = await screen.findByRole('presentation');

    fireEvent.keyDown(popover, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    expect(popover).toBeVisible();
  });

  it('keeps a new preview open when the previous details popup finishes closing', async () => {
    renderPopup();
    fireEvent.click(screen.getByText('Show details'));
    const popover = await screen.findByRole('presentation');

    fireEvent.keyDown(popover, { key: 'Escape' });
    fireEvent.click(screen.getByText('Show preview'));
    expect(await screen.findByText('Preview content')).toBeVisible();

    await waitFor(() => expect(popover).not.toBeInTheDocument());
    expect(screen.getByText('Preview content')).toBeVisible();
  });
});
