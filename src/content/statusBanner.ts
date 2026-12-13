//====================================================================================================
//  Status Banner
//====================================================================================================
//
//    A small bar fixed to the top of the study page which shows the safety net's status.
//    Text is set with `textContent`, never as HTML.
//

import type { IDisposable } from '../abstractions/disposable.ts';
import type { Status, StatusAction, StatusLevel } from '../lichess/study/editStatus.ts';

const COLORS: Readonly<Record<Exclude<StatusLevel, 'ok'>, readonly [background: string, foreground: string]>> =
{
    danger: ['#7a1f1f', '#fff'],
    warn: ['#7a5b00', '#fff'],
    info: ['#24425e', '#fff'],
};

const LABELS: Readonly<Record<StatusAction, string>> =
{
    copyPgn: 'Copy my version (PGN)',
    downloadPgn: 'Download PGN',
    dismiss: 'Dismiss',
    resume: 'Resume syncing',
};

export class StatusBanner implements IDisposable
{
    private readonly _document: Document;
    private readonly _bar: HTMLDivElement;
    private readonly _text: HTMLSpanElement;
    private readonly _buttons: HTMLSpanElement;
    private readonly _onAction: (action: StatusAction) => void;

    constructor(document: Document, onAction: (action: StatusAction) => void)
    {
        this._document = document;
        this._onAction = onAction;

        this._bar = document.createElement('div');
        this._bar.id = 'lichess-studio-banner';

        Object.assign(this._bar.style,
        {
            position: 'fixed',
            top: '0',
            left: '0',
            right: '0',
            zIndex: '99999',
            display: 'none',
            padding: '8px 12px',
            font: '14px/1.4 system-ui, sans-serif',
            alignItems: 'center',
            gap: '12px',
        });

        this._text = document.createElement('span');
        this._text.style.flex = '1';

        this._buttons = document.createElement('span');

        this._bar.append(this._text, this._buttons);

        (document.body ?? document.documentElement).append(this._bar);
    }

    public render(status: Status): void
    {
        if (status.level === 'ok')
        {
            this._bar.style.display = 'none';
            return;
        }

        const [background, foreground] = COLORS[status.level];

        this._bar.style.background = background;
        this._bar.style.color = foreground;
        this._bar.style.display = 'flex';
        this._text.textContent = status.text;

        this._buttons.replaceChildren(...status.actions.map((action) => this.button(action)));
    }

    public dispose(): void
    {
        this._bar.remove();
    }

    private button(action: StatusAction): HTMLButtonElement
    {
        const button = this._document.createElement('button');

        button.textContent = LABELS[action];
        button.style.marginLeft = '8px';
        button.onclick = () => this._onAction(action);

        return button;
    }
}
