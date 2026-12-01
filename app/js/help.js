import { el, clear } from './ui.js';
import { state, can } from './state.js';
import { HELP_TOPICS, MODULE_FOR } from './help-content.js';

/**
 * The in-app guide: what each screen is for, and what every button on it
 * does. Opened from the ? beside the account name in the header, and it
 * opens on the screen the person is looking at.
 *
 * Written for the people doing the HR work, not for developers. Each topic
 * is one screen of the system; `shared` is shown first because the same
 * toolbar and the same row buttons appear on nearly every screen, and once
 * they are understood the rest is quick.
 *
 * The words themselves live in help-content.js, so `npm run docs:manual`
 * can print the same guide as a PDF without a browser.
 */

const visibleTopics = () => HELP_TOPICS.filter(topic => {
  const module = MODULE_FOR[topic.id];
  return !module || can(module, 'read');
});

function topicBody(topic) {
  const body = el('div', { class: 'help-body' });
  body.append(el('h3', { text: topic.title }), el('p', { class: 'help-intro', text: topic.intro }));

  if (topic.steps?.length) {
    body.append(
      el('h4', { text: 'Step by step' }),
      el('ol', { class: 'help-steps' }, topic.steps.map(step => el('li', { text: step })))
    );
  }
  if (topic.buttons?.length) {
    body.append(
      el('h4', { text: 'What each button does' }),
      el('dl', { class: 'help-buttons' }, topic.buttons.flatMap(([name, what]) => [
        el('dt', { text: name }),
        el('dd', { text: what })
      ]))
    );
  }
  if (topic.notes?.length) {
    body.append(
      el('h4', { text: 'Worth knowing' }),
      el('ul', { class: 'help-notes' }, topic.notes.map(note => el('li', { text: note })))
    );
  }
  return body;
}

/**
 * Opens the guide. `startId` is a screen id, so the ? in the header opens on
 * whatever the person is looking at; anything unknown falls back to the
 * shared-basics topic.
 */
export function openHelp(startId = 'shared') {
  const topics = visibleTopics();
  let current = topics.find(topic => topic.id === startId) || topics[0];

  const backdrop = el('div', { class: 'modal-backdrop' });
  const list = el('nav', { class: 'help-list', 'aria-label': 'Guide contents' });
  const pane = el('div', { class: 'help-pane', tabindex: '-1' });

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = event => { if (event.key === 'Escape') close(); };

  function paint() {
    clear(pane).append(topicBody(current));
    pane.scrollTop = 0;
    for (const button of list.querySelectorAll('button')) {
      const active = button.dataset.topic === current.id;
      button.classList.toggle('active', active);
      button.setAttribute('aria-current', active ? 'true' : 'false');
    }
  }

  for (const topic of topics) {
    list.append(el('button', {
      type: 'button', class: 'help-link', dataset: { topic: topic.id }, text: topic.title,
      onclick: () => { current = topic; paint(); pane.focus(); }
    }));
  }

  backdrop.append(el('div', { class: 'modal-card modal-wide help-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'How to use this program' }, [
    el('header', { class: 'modal-head' }, [
      el('div', {}, [
        el('h3', { text: 'How to use this program' }),
        el('p', {
          class: 'modal-description',
          text: `KAM TEAM HRIS — a guide to each screen and every button on it. You are signed in as ${state.user?.role || 'a user'}, so this shows the screens that role can open.`
        })
      ]),
      el('button', { class: 'modal-close', type: 'button', 'aria-label': 'Close', text: '✕', onclick: close })
    ]),
    el('div', { class: 'help-layout' }, [list, pane]),
    el('footer', { class: 'modal-foot' }, [
      el('button', { class: 'btn btn-primary', type: 'button', text: 'Close', onclick: close })
    ])
  ]));

  backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(backdrop);
  paint();
  pane.focus();
}

