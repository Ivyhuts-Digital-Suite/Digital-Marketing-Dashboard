import { describe, expect, it } from 'vitest';
import { contentOutput, fileName, htmlAsText, rowsAsText } from './outputs-text';

describe('copy and download text', () => {
  it('names files after their type without doubling or unsafe characters', () => {
    expect(fileName('Room: tour/1', 'video/mp4')).toBe('Room tour 1.mp4');
    expect(fileName('photo.jpeg', 'image/jpeg')).toBe('photo.jpeg');
    expect(fileName('', 'application/octet-stream')).toBe('download');
  });

  it('writes labelled rows, skipping empty and non-text values', () => {
    expect(rowsAsText([['Offer', 'Rooms'], ['Empty', ''], ['Node', {}], ['Count', 3]])).toBe('Offer:\nRooms\n\nCount:\n3');
  });

  it('turns an article and a post into readable text', () => {
    expect(htmlAsText('<p>Rooms &amp; flats</p><ul><li>One</li></ul>')).toBe('Rooms & flats\n- One');
    const article = contentOutput('BLOG', 'A <guide>', { introduction: '<p>Start</p>', sections: [{ heading: 'Where', html: '<p>Here</p>' }], cta: 'Browse' }, (h) => h);
    expect(article.text).toBe('A <guide>\n\nStart\n\nWhere\nHere\n\nBrowse');
    expect(article.html).toContain('<h1>A &lt;guide&gt;</h1>');
    expect(article.html).toContain('<h2>Where</h2><p>Here</p>');
    expect(contentOutput('SOCIAL', 't', { hook: 'Hi', hashtags: ['#a', '#b'], slides: [{ title: 'One', text: 'x' }] }, (h) => h)).toEqual({ text: 'Hi\n\n#a #b\n\nSlides\n1. One\nx', html: null });
  });
});
