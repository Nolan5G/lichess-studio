//====================================================================================================
//  Status Banner
//====================================================================================================
//
//    A small bar fixed to the top of the study page which shows the safety net's status.
//    Text is set with `textContent`, never as HTML.
//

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

export class StatusBanner
{
    readonly #document: Document;
    readonly #bar: HTMLDivElement;
    readonly #text: HTMLSpanElement;
    readonly #buttons: HTMLSpanElement;
    readonly #onAction: (action: StatusAction) => void;

    constructor(document: Document, onAction: (action: StatusAction) => void)
    {
        this.#document = document;
        this.#onAction = onAction;

        this.#bar = document.createElement('div');
        this.#bar.id = 'lichess-studio-banner';

        Object.assign(this.#bar.style,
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

        this.#text = document.createElement('span');
        this.#text.style.flex = '1';

        this.#buttons = document.createElement('span');

        this.#bar.append(this.#text, this.#buttons);

        (document.body ?? document.documentElement).append(this.#bar);
    }

    render(status: Status): void
    {
        if (status.level === 'ok')
        {
            this.#bar.style.display = 'none';
            return;
        }

        const [background, foreground] = COLORS[status.level];

        this.#bar.style.background = background;
        this.#bar.style.color = foreground;
        this.#bar.style.display = 'flex';
        this.#text.textContent = status.text;

        this.#buttons.replaceChildren(...status.actions.map((action) => this.#button(action)));
    }

    destroy(): void
    {
        this.#bar.remove();
    }

    #button(action: StatusAction): HTMLButtonElement
    {
        const button = this.#document.createElement('button');

        button.textContent = LABELS[action];
        button.style.marginLeft = '8px';
        button.onclick = () => this.#onAction(action);

        return button;
    }
}
