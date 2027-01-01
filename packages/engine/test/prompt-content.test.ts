import { describe, expect, test } from 'bun:test';
import { buildPromptContent } from '../src/adapters/acp/prompt-content';

const image = (label: string) => ({
  mediaType: 'image/png',
  dataBase64: `data-${label}`,
  label,
});

describe('buildPromptContent', () => {
  test('joins context ahead of a prompt without pictures as one text block', () => {
    expect(
      buildPromptContent({
        prefix: ['instructions', 'prior'],
        prompt: 'hello',
        images: [],
        imagesSupported: true,
      }),
    ).toEqual([{ type: 'text', text: 'instructions\n\nprior\n\nhello' }]);
  });

  test('places each picture right after its marker so its position is explicit', () => {
    expect(
      buildPromptContent({
        prefix: ['context'],
        prompt: 'Before [image: a.png] middle [image: b.png] after',
        images: [image('a.png'), image('b.png')],
        imagesSupported: true,
      }),
    ).toEqual([
      { type: 'text', text: 'context\n\nBefore [image: a.png]' },
      { type: 'image', mimeType: 'image/png', data: 'data-a.png' },
      { type: 'text', text: ' middle [image: b.png]' },
      { type: 'image', mimeType: 'image/png', data: 'data-b.png' },
      { type: 'text', text: ' after' },
    ]);
  });

  test('binds the appended marker, not a typed mention of the same name', () => {
    expect(
      buildPromptContent({
        prefix: [],
        prompt: 'I typed [image: a.png] then [image: a.png]',
        images: [image('a.png')],
        imagesSupported: true,
      }),
    ).toEqual([
      { type: 'text', text: 'I typed [image: a.png] then [image: a.png]' },
      { type: 'image', mimeType: 'image/png', data: 'data-a.png' },
    ]);
  });

  test('matches a label that itself contains a closing bracket', () => {
    expect(
      buildPromptContent({
        prefix: [],
        prompt: 'See [image: capture [1].png] here',
        images: [image('capture [1].png')],
        imagesSupported: true,
      }),
    ).toEqual([
      { type: 'text', text: 'See [image: capture [1].png]' },
      { type: 'image', mimeType: 'image/png', data: 'data-capture [1].png' },
      { type: 'text', text: ' here' },
    ]);
  });

  test('keeps unknown markers as text and delivers unmatched pictures after the text', () => {
    expect(
      buildPromptContent({
        prefix: [],
        prompt: 'See [image: missing.png] here',
        images: [image('extra.png')],
        imagesSupported: true,
      }),
    ).toEqual([
      { type: 'text', text: 'See [image: missing.png] here' },
      { type: 'image', mimeType: 'image/png', data: 'data-extra.png' },
    ]);
  });

  test('does not bind markers in context and notes undelivered pictures without image support', () => {
    expect(
      buildPromptContent({
        prefix: ['earlier [image: a.png]'],
        prompt: 'now [image: a.png]',
        images: [image('a.png')],
        imagesSupported: false,
      }),
    ).toEqual([
      {
        type: 'text',
        text:
          'earlier [image: a.png]\n\nnow [image: a.png]\n\n' +
          '(The attached images could not be delivered: this agent does not accept images. Tell the user.)',
      },
    ]);
  });
});
