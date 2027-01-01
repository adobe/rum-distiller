/*
 * Copyright 2024 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { facets, facetFns } from '../facets.js';
import { DataChunks } from '../distiller.js';
import { pageViews, visits, engagement } from '../series.js';
import { addCalculatedProps } from '../utils.js';

const testFile = new URL('cruncher.fixture.json', import.meta.url);
const testChunks = JSON.parse(readFileSync(testFile));

describe('facets:userAgent', () => {
  it('userAgent:bare', () => {
    assert.deepEqual(facets.userAgent({ userAgent: 'foo' }), ['foo']);
    assert.deepEqual(facets.userAgent({ userAgent: 'desktop:windows' }), ['desktop', 'desktop:windows']);
  });

  it('userAgent:webdriver', () => {
    assert.deepEqual(facets.userAgent({ userAgent: 'bot:webdriver' }), ['bot', 'bot:webdriver']);
  });

  it('userAgent:webdriver keeps the bot subtype', () => {
    assert.deepEqual(
      facets.userAgent({ userAgent: 'bot:monitoring:webdriver' }),
      ['bot', 'bot:monitoring', 'bot:monitoring:webdriver', 'bot:webdriver'],
    );
    assert.deepEqual(
      facets.userAgent({ userAgent: 'bot:ai:gptbot:webdriver' }),
      ['bot', 'bot:ai', 'bot:ai:gptbot', 'bot:ai:gptbot:webdriver', 'bot:webdriver'],
    );
  });

  it('userAgent:webdriver only rolls up as a trailing bot marker', () => {
    assert.deepEqual(
      facets.userAgent({ userAgent: 'desktop:windows:webdriver' }),
      ['desktop', 'desktop:windows', 'desktop:windows:webdriver'],
    );
    assert.deepEqual(
      facets.userAgent({ userAgent: 'bot:monitoring:webdriver:x' }),
      ['bot', 'bot:monitoring', 'bot:monitoring:webdriver', 'bot:monitoring:webdriver:x'],
    );
  });

  it('userAgent:webdriver stays final next to clicks', () => {
    const click = { checkpoint: 'click', source: '.cta', userAgent: 'desktop:windows' };
    const bundle = { userAgent: 'bot:monitoring:webdriver', events: [click] };
    assert.ok(facets.userAgent(bundle).includes('bot:webdriver'));
    assert.ok(!facets.userAgent(bundle).includes('desktop'));
  });

  it('userAgent:webdriver filters by subtype and by marker', () => {
    const base = {
      host: 'example.com',
      time: '2024-05-06T00:00:04.444Z',
      timeSlot: '2024-05-06T00:00:00.000Z',
      url: 'https://example.com/',
      weight: 100,
      events: [{ checkpoint: 'top' }],
    };
    const d = new DataChunks();
    d.load([{
      date: '2024-05-06',
      rumBundles: [
        { ...base, id: 'monitor', userAgent: 'bot:monitoring' },
        { ...base, id: 'monitor-webdriver', userAgent: 'bot:monitoring:webdriver' },
        { ...base, id: 'webdriver', userAgent: 'bot:webdriver' },
        { ...base, id: 'human', userAgent: 'desktop:windows' },
      ],
    }]);
    d.addFacet('userAgent', facets.userAgent);
    d.filter = { userAgent: ['bot:monitoring'] };
    assert.deepEqual(d.filtered.map((b) => b.id).sort(), ['monitor', 'monitor-webdriver']);
    d.filter = { userAgent: ['bot:webdriver'] };
    assert.deepEqual(d.filtered.map((b) => b.id).sort(), ['monitor-webdriver', 'webdriver']);
    d.filter = { userAgent: ['bot'] };
    assert.deepEqual(d.filtered.map((b) => b.id).sort(), ['monitor', 'monitor-webdriver', 'webdriver']);
  });

  it('userAgent:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('userAgent', facets.userAgent);

    // 11 distinct user agents in total
    assert.equal(d.facets.userAgent.length, 11);
    // most common user agent is desktop
    assert.equal(d.facets.userAgent[0].value, 'desktop');

    // estimators API returns Chao1 per facet (bundle counts)
    const estUA = d.estimators.userAgent.chao1;
    assert.ok(typeof estUA.sObs === 'number');
    assert.ok(Array.isArray(estUA.ci));

    // sanity check on values
    assert.ok(estUA.sHat >= estUA.sObs);
  });
});

describe('facets:personalAgent', () => {
  const pa = (userAgent) => facets.personalAgent({ userAgent });

  it('rolls up personal agents like userAgent', () => {
    assert.deepEqual(pa('bot:ai:chatgpt-agent'), ['agent', 'agent:chatgpt']);
    assert.deepEqual(pa('bot:ai:meta-agent'), ['agent', 'agent:meta']);
    assert.deepEqual(pa('bot:ai:claude-agent'), ['agent', 'agent:claude']);
    assert.deepEqual(pa('bot:ai:google-agent'), ['agent', 'agent:google']);
    assert.deepEqual(pa('bot:ai:manus-user'), ['agent', 'agent:manus']);
    assert.deepEqual(pa('bot:ai:grok-agent'), ['agent', 'agent:grok']);
  });

  it('classifies hosted agent browsers as platforms', () => {
    assert.deepEqual(pa('bot:ai:agentcore-browser'), ['platform', 'platform:agentcore']);
    assert.deepEqual(pa('bot:cloudflare-browser'), ['platform', 'platform:cloudflare']);
  });

  it('classifies user-triggered fetchers', () => {
    assert.deepEqual(pa('bot:ai:chatgpt-user'), ['fetcher', 'fetcher:chatgpt']);
    assert.deepEqual(pa('bot:ai:claude-user'), ['fetcher', 'fetcher:claude']);
    assert.deepEqual(pa('bot:ai:perplexity-user'), ['fetcher', 'fetcher:perplexity']);
    assert.deepEqual(pa('bot:ai:mistralai-user'), ['fetcher', 'fetcher:mistral']);
    assert.deepEqual(pa('bot:ai:meta-externalfetcher'), ['fetcher', 'fetcher:meta']);
    assert.deepEqual(pa('bot:ai:parallel-user'), ['fetcher', 'fetcher:parallel']);
  });

  it('gives humans, crawlers and other bots no value', () => {
    [
      'desktop', 'desktop:windows', 'mobile:ios', 'undefined',
      'bot', 'bot:ai', 'bot:ai:gptbot', 'bot:ai:meta-externalagent', 'bot:ai:claudebot',
      'bot:ai:oai-searchbot', 'bot:search', 'bot:webdriver', 'bot:monitoring',
      'bot:untrusted', 'bot:hidden', 'bot:cloudflare',
      // the name alone does not count, only the label in its place
      'bot:chatgpt-agent', 'desktop:bot:ai:chatgpt-agent',
    ].forEach((ua) => assert.deepEqual(pa(ua), [], ua));
    assert.deepEqual(facets.personalAgent({}), []);
  });

  it('ignores trailing markers on a known label', () => {
    // the collector may append `:webdriver` to a bot class, see #147 and #149
    assert.deepEqual(pa('bot:ai:chatgpt-agent:webdriver'), ['agent', 'agent:chatgpt']);
    assert.deepEqual(pa('bot:cloudflare-browser:webdriver'), ['platform', 'platform:cloudflare']);
  });

  it('personalAgent:DataChunks', () => {
    const bundle = (id, userAgent) => ({
      id,
      host: 'www.example.com',
      time: '2026-10-29T10:00:00.000Z',
      timeSlot: '2026-10-29T10:00:00.000Z',
      url: 'https://www.example.com/',
      userAgent,
      weight: 100,
      events: [{ checkpoint: 'top', timeDelta: 1 }],
    });
    const d = new DataChunks();
    d.load([{
      date: '2026-10-29',
      hour: 10,
      rumBundles: [
        bundle('a', 'bot:ai:meta-agent'),
        bundle('b', 'bot:ai:meta-agent'),
        bundle('c', 'bot:ai:chatgpt-agent'),
        bundle('d', 'bot:cloudflare-browser'),
        bundle('e', 'bot:ai:mistralai-user'),
        bundle('f', 'desktop:windows'),
        bundle('g', 'bot:ai:gptbot'),
      ],
    }]);
    d.addSeries('pageViews', pageViews);
    d.addFacet('personalAgent', facets.personalAgent);

    const counts = Object.fromEntries(d.facets.personalAgent
      .map(({ value, metrics }) => [value, metrics.pageViews.sum]));
    assert.deepEqual(counts, {
      agent: 300,
      'agent:meta': 200,
      'agent:chatgpt': 100,
      platform: 100,
      'platform:cloudflare': 100,
      fetcher: 100,
      'fetcher:mistral': 100,
    });

    d.filter = { personalAgent: ['agent'] };
    assert.equal(d.totals.pageViews.sum, 300);
    d.filter = { personalAgent: ['agent:chatgpt', 'fetcher'] };
    assert.equal(d.totals.pageViews.sum, 200);
  });
});

describe('facets:url', () => {
  it('url:bare', () => {
    assert.equal(facets.url({ url: 'https://www.example.com/path/to/page' }), 'https://www.example.com/path/to/page');
    assert.equal(facets.url({ url: 'https://www.example.com/user/12345' }), `https://www.example.com/user/${encodeURIComponent('<number>')}`);
    assert.equal(facets.url({ url: 'https://www.example.com/user/2020013579' }), `https://www.example.com/user/${encodeURIComponent('<number>')}`);
    // note the below test will start failing in 2027 due to the five year lookback
    // simply update the year at that time
    assert.equal(facets.url({ url: 'https://www.example.com/user/2021013579' }), `https://www.example.com/user/2021013579`);
    assert.equal(facets.url({ url: 'https://www.example.com/user/2026013579' }), `https://www.example.com/user/2026013579`);
    assert.equal(facets.url({ url: 'https://www.example.com/hash/a1b2c3d4e5f6' }), `https://www.example.com/hash/${encodeURIComponent('<hex>')}`);
    assert.equal(facets.url({ url: 'https://www.example.com/path/to/page?query=string#fragment' }), 'https://www.example.com/path/to/page?query=string#fragment');
    // base64 encoded data in path
    assert.equal(facets.url({ url: 'https://www.example.com/path/VGVzdHMgYXJlIGtpbmRhIGltcG9ydGFudA==' }), `https://www.example.com/path/${encodeURIComponent('<base64>')}`);
    // uuid in path
    assert.equal(facets.url({ url: 'https://www.example.com/path/123e4567-e89b-12d3-a456-426614174000' }), `https://www.example.com/path/${encodeURIComponent('<uuid>')}`);
    // long path
    assert.equal(facets.url({ url: 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit-1234567890-abcdefghijklmnopqrstuvwxyz' }), 'https://www.example.com/path/...');
    assert.equal(facets.url({ url: 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit.1234567890.abcdefghijklmnopqrstuvwxyz' }), 'https://www.example.com/path/...');
    assert.equal(facets.url({ url: 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit-abcdefghijklmnopqrstuvwxyz' }), 'https://www.example.com/path/...');
    assert.equal(facets.url({ url: 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon' }), 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon');
    assert.equal(facets.url({ url: 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon.html' }), 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon.html');
    assert.equal(facets.url({ url: 'https://www.example.com/consumer84899324c8-5ef06d65eba5&cui=47cea5903b64448fad519184899324c8-5ef06d65eba5&EulaDt=20220413&expdt=20240918&hardware_id=c715069c77fa4b74040b459e3307c6d5&messageid=fbde7912-ef73-4793-bd1d-aec0aed2a945&pkgid=539&rcode=16.0+R122&resellerid=1357&rnwsrc=ngm&sessionid=7f3d8203' }), 'https://www.example.com/...');
    assert.equal(facets.url({ url: 'https://www.example.com/th/search/%E0%B9%80%E0%B8%AD%E0%B8%99%E0%B8%8A%E0%B8%B1%E0%B8%A7%E0%B8%A3%E0%B9%8C%20%E0%B9%82%E0%B8%81%E0%B8%A5%E0%B8%94%E0%B9%8C%20%E0%B8%AD%E0%B8%B2%E0%B8%AB%E0%B8%B2%E0%B8%A3%E0%B8%AA%E0%B8%B9%E0%B8%95%E0%B8%A3%E0%B8%84%E0%B8%A3%E0%B8%9A%E0%B8%96%E0%B9%89%E0%B8%A7%E0%B8%99' }), 'https://www.example.com/th/search/...');
    assert.equal(facets.url({ url: 'https://www.example.com/it_it/catalog/product_compare/index/uenc/aHR0cHM6Ly93d3cucGFzc2lvbmViZWF1dHkuY29tL2l0X2l0L2N1c3RvbWVyL3NlY3Rpb24vbG9hZC8_Xz0xNzMxMDY4Nzg3NjQxJmZvcmNlX25ld19zZWN0aW9uX3RpbWVzdGFtcD1mYWxzZSZzZWN0aW9ucz1jdXN0b21lciUyQ2NvbXBhcmUtcHJvZHVjdHMlMkNsYXN0LW9yZGVyZWQtaXRlbXMlMkNj' }), 'https://www.example.com/it_it/catalog/product_compare/index/uenc/...');
    assert.equal(facets.url({ url: 'https://www.example.com/en/misc/car-configurator.html/navigate/614b81df27aa19e8c740599546d9cf2d/configuration/continental_gt/continental-gt-speed-first-edition/byPRs007F4561RjE0IDY2MDEtRjU2ICAgICA5OS1HUEJMUEJMLUdQQ1JQQ1ItR1BGOFBGOC1HUEZNUEZNLUdQR0xQR0wtR1BJTFBJTC1HUExQUExQLUdSRDhSRDgtR1RGSVpXL' }), `https://www.example.com/en/misc/car-configurator.html/navigate/${encodeURIComponent('<hex>')}/configuration/continental_gt/continental-gt-speed-first-edition/${encodeURIComponent('<base64>')}`);

    assert.equal(facets.url({ domain: 'custom.domain' }), 'custom.domain');
  });

  it('url:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('url', facets.url);

    // Assert that we have facets for URL
    assert.ok(d.facets.url.length > 0);
    assert.equal(d.facets.url.length, 92);

    assert.equal(d.facets.url[0].value, 'https://www.aem.live/home');
  });
});

describe('facets:plainURL', () => {
  it('plainURL:bare', () => {
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/to/page' }), 'https://www.example.com/path/to/page');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/user/12345' }), 'https://www.example.com/user/12345');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/hash/a1b2c3d4e5f6' }), 'https://www.example.com/hash/a1b2c3d4e5f6');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/to/page?query=string#fragment' }), 'https://www.example.com/path/to/page');
    // base64 encoded data in path
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/VGVzdHMgYXJlIGtpbmRhIGltcG9ydGFudA==' }), 'https://www.example.com/path/VGVzdHMgYXJlIGtpbmRhIGltcG9ydGFudA==');
    // uuid in path
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/123e4567-e89b-12d3-a456-426614174000' }), 'https://www.example.com/path/123e4567-e89b-12d3-a456-426614174000');
    // long path
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit-1234567890-abcdefghijklmnopqrstuvwxyz' }), 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit-1234567890-abcdefghijklmnopqrstuvwxyz');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit-abcdefghijklmnopqrstuvwxyz' }), 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit-abcdefghijklmnopqrstuvwxyz');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit.1234567890.abcdefghijklmnopqrstuvwxyz.html' }), 'https://www.example.com/path/loremlipsumdolorsitametconsecteturadipiscingelit.1234567890.abcdefghijklmnopqrstuvwxyz.html');
    assert.equal(facets.plainURL({ url: 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon' }), 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon');
    assert.equal(facets.plainURL({ url: 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon.html' }), 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon.html');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/consumer84899324c8-5ef06d65eba5&cui=47cea5903b64448fad519184899324c8-5ef06d65eba5&EulaDt=20220413&expdt=20240918&hardware_id=c715069c77fa4b74040b459e3307c6d5&messageid=fbde7912-ef73-4793-bd1d-aec0aed2a945&pkgid=539&rcode=16.0+R122&resellerid=1357&rnwsrc=ngm&sessionid=7f3d8203' }), 'https://www.example.com/consumer84899324c8-5ef06d65eba5&cui=47cea5903b64448fad519184899324c8-5ef06d65eba5&EulaDt=20220413&expdt=20240918&hardware_id=c715069c77fa4b74040b459e3307c6d5&messageid=fbde7912-ef73-4793-bd1d-aec0aed2a945&pkgid=539&rcode=16.0+R122&resellerid=1357&rnwsrc=ngm&sessionid=7f3d8203');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/th/search/%E0%B9%80%E0%B8%AD%E0%B8%99%E0%B8%8A%E0%B8%B1%E0%B8%A7%E0%B8%A3%E0%B9%8C%20%E0%B9%82%E0%B8%81%E0%B8%A5%E0%B8%94%E0%B9%8C%20%E0%B8%AD%E0%B8%B2%E0%B8%AB%E0%B8%B2%E0%B8%A3%E0%B8%AA%E0%B8%B9%E0%B8%95%E0%B8%A3%E0%B8%84%E0%B8%A3%E0%B8%9A%E0%B8%96%E0%B9%89%E0%B8%A7%E0%B8%99' }), 'https://www.example.com/th/search/%E0%B9%80%E0%B8%AD%E0%B8%99%E0%B8%8A%E0%B8%B1%E0%B8%A7%E0%B8%A3%E0%B9%8C%20%E0%B9%82%E0%B8%81%E0%B8%A5%E0%B8%94%E0%B9%8C%20%E0%B8%AD%E0%B8%B2%E0%B8%AB%E0%B8%B2%E0%B8%A3%E0%B8%AA%E0%B8%B9%E0%B8%95%E0%B8%A3%E0%B8%84%E0%B8%A3%E0%B8%9A%E0%B8%96%E0%B9%89%E0%B8%A7%E0%B8%99');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/it_it/catalog/product_compare/index/uenc/aHR0cHM6Ly93d3cucGFzc2lvbmViZWF1dHkuY29tL2l0X2l0L2N1c3RvbWVyL3NlY3Rpb24vbG9hZC8_Xz0xNzMxMDY4Nzg3NjQxJmZvcmNlX25ld19zZWN0aW9uX3RpbWVzdGFtcD1mYWxzZSZzZWN0aW9ucz1jdXN0b21lciUyQ2NvbXBhcmUtcHJvZHVjdHMlMkNsYXN0LW9yZGVyZWQtaXRlbXMlMkNj' }), 'https://www.example.com/it_it/catalog/product_compare/index/uenc/aHR0cHM6Ly93d3cucGFzc2lvbmViZWF1dHkuY29tL2l0X2l0L2N1c3RvbWVyL3NlY3Rpb24vbG9hZC8_Xz0xNzMxMDY4Nzg3NjQxJmZvcmNlX25ld19zZWN0aW9uX3RpbWVzdGFtcD1mYWxzZSZzZWN0aW9ucz1jdXN0b21lciUyQ2NvbXBhcmUtcHJvZHVjdHMlMkNsYXN0LW9yZGVyZWQtaXRlbXMlMkNj');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/en/misc/car-configurator.html/navigate/614b81df27aa19e8c740599546d9cf2d/configuration/continental_gt/continental-gt-speed-first-edition/byPRs007F4561RjE0IDY2MDEtRjU2ICAgICA5OS1HUEJMUEJMLUdQQ1JQQ1ItR1BGOFBGOC1HUEZNUEZNLUdQR0xQR0wtR1BJTFBJTC1HUExQUExQLUdSRDhSRDgtR1RGSVpXL' }), 'https://www.example.com/en/misc/car-configurator.html/navigate/614b81df27aa19e8c740599546d9cf2d/configuration/continental_gt/continental-gt-speed-first-edition/byPRs007F4561RjE0IDY2MDEtRjU2ICAgICA5OS1HUEJMUEJMLUdQQ1JQQ1ItR1BGOFBGOC1HUEZNUEZNLUdQR0xQR0wtR1BJTFBJTC1HUExQUExQLUdSRDhSRDgtR1RGSVpXL');

    assert.equal(facets.plainURL({ domain: 'custom.domain' }), 'custom.domain');
  });

  it('plainURL:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('plainURL', facets.plainURL);

    // Assert that we have facets for URL
    assert.ok(d.facets.plainURL.length > 0);
    assert.equal(d.facets.plainURL.length, 92);

    assert.equal(d.facets.plainURL[0].value, 'https://www.aem.live/home');

    // chao1 estimates for plainURL facet
    const estURL = d.estimators.plainURL.chao1;
    assert.ok(estURL.sHat >= estURL.sObs);
  });

  it('estimators:errors', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('plainURL', facets.plainURL);
    // Accessing a non-existent facet should be undefined on the container
    // but not throw at definition time; computed getters evaluate on access
    assert.equal(d.estimators.nope, undefined);
  });
});

describe('facets:plainURL', () => {
  it('plainURL:bare', () => {
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/to/page' }), 'https://www.example.com/path/to/page');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/user/12345' }), 'https://www.example.com/user/12345');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/hash/a1b2c3d4e5f6' }), 'https://www.example.com/hash/a1b2c3d4e5f6');
    assert.equal(facets.plainURL({ url: 'https://www.example.com/path/to/page?query=string#fragment' }), 'https://www.example.com/path/to/page');
    assert.equal(facets.plainURL({ url: 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon' }), 'https://blog.adobe.com/en/publish/2024/09/11/bringing-gen-ai-to-video-adobe-firefly-video-model-coming-soon');
  });
});

describe('facets:checkpoint', () => {
  it('checkpoint:bare', () => {
    assert.deepEqual(
      facets.checkpoint({ events: [{ checkpoint: 'consent' }] }),
      ['consent'],
    );
    assert.deepEqual(facets.checkpoint({
      events: [{ checkpoint: 'consent' }, { checkpoint: 'consent' }],
    }), ['consent']);
    assert.deepEqual(facets.checkpoint({
      events: [{ checkpoint: 'consent' }, { checkpoint: 'network' }],
    }), ['consent', 'network']);
  });

  it('checkpoint:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('checkpoint', facets.checkpoint);

    assert.equal(d.facets.checkpoint.length, 30);
    assert.equal(d.facets.checkpoint[0].value, 'top');
  });
});

describe('facets:vitals', () => {
  it('vitals:bare', () => {
    assert.deepEqual(facets.vitals({ cwvLCP: 1000 }), ['goodLCP']);
  });

  it('vitals:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('vitals', facets.vitals);

    assert.equal(d.facets.vitals.length, 9);
    assert.equal(d.facets.vitals[0].value, 'goodLCP');
  });
});

describe('facets:lcpTarget', () => {
  it('lcpTarget:bare', () => {
    assert.deepEqual(facets.lcpTarget({ events: [{ checkpoint: 'cwv-lcp', target: 'img' }] }), ['img']);
  });

  it('lcpTarget:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('lcpTarget', facets.lcpTarget);

    assert.equal(d.facets.lcpTarget.length, 0);
  });
});

describe('facets:lcpSource', () => {
  it('lcpSource:bare', () => {
    assert.deepEqual(facets.lcpSource({ events: [{ checkpoint: 'cwv-lcp', source: 'img' }] }), ['img']);
  });

  it('lcpSource:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('lcpSource', facets.lcpSource);

    assert.equal(d.facets.lcpSource.length, 0);
  });
});

describe('facets:acquisitionSource', () => {
  it('acquisitionSource:bare', () => {
    assert.deepEqual(facets.acquisitionSource({ events: [{ checkpoint: 'acquisition', source: 'paid:video:youtube' }] }), ['paid', 'paid:video', 'paid:video:youtube']);
  });

  const acquisition = (events) => facets.acquisitionSource({ events }).pop();
  const chatgptAdClick = [
    { checkpoint: 'enter', source: 'https://chatgpt.com/' },
    { checkpoint: 'paid', source: 'openai', target: 'oppref' },
    { checkpoint: 'utm', source: 'utm_source', target: 'chatgpt.com' },
  ];

  it('acquisitionSource:paid wins over AI', () => {
    assert.equal(acquisition(chatgptAdClick), 'paid:ai:chatgpt');
  });

  it('acquisitionSource:paid wins regardless of event order', () => {
    assert.equal(acquisition([...chatgptAdClick].reverse()), 'paid:ai:chatgpt');
  });

  it('acquisitionSource:AI tag with a search referrer is organic search', () => {
    assert.equal(acquisition([
      { checkpoint: 'enter', source: 'https://www.google.com/' },
      { checkpoint: 'utm', source: 'utm_source', target: 'chatgpt.com' },
    ]), 'earned:search:google');
  });

  it('acquisitionSource:AI referrers without tags', () => {
    [
      ['android-app://com.openai.chatgpt/', 'earned:ai:chatgpt'],
      ['https://chat.openai.com/c/123', 'earned:ai:chatgpt'],
      ['https://copilot.com/', 'earned:ai:copilot'],
      ['https://copilot.microsoft.com/', 'earned:ai:copilot'],
      ['https://copilot.cloud.microsoft/', 'earned:ai:copilot'],
      ['https://m365copilotapp.svc.cloud.microsoft/', 'earned:ai:copilot'],
      ['https://cr.m365copilotapp.svc.cloud.microsoft/', 'earned:ai:copilot'],
      ['https://gemini.google.com/', 'earned:ai:gemini'],
      ['https://www.perplexity.ai/', 'earned:ai:perplexity'],
      ['https://claude.ai/', 'earned:ai:claude'],
    ].forEach(([source, expected]) => {
      assert.equal(acquisition([{ checkpoint: 'enter', source }]), expected, source);
    });
  });

  it('acquisitionSource:AI tags without referrer', () => {
    assert.equal(acquisition([
      { checkpoint: 'enter', source: '(direct)' },
      { checkpoint: 'utm', source: 'utm_source', target: 'copilot.com?form=MG0AUO' },
    ]), 'earned:ai:copilot');
    assert.equal(acquisition([
      { checkpoint: 'enter', source: '(direct)' },
      { checkpoint: 'utm', source: 'utm_source', target: 'geminiforbusiness' },
    ]), 'earned:ai:gemini');
  });

  it('acquisitionSource:AI referrer and AI tag count once', () => {
    assert.deepEqual(facets.acquisitionSource({
      events: [
        { checkpoint: 'enter', source: 'https://chatgpt.com/' },
        { checkpoint: 'utm', source: 'utm_source', target: 'chatgpt.com' },
      ],
    }), ['earned', 'earned:ai', 'earned:ai:chatgpt']);
  });

  it('acquisitionSource:AI referrer wins over other tags', () => {
    assert.equal(acquisition([
      { checkpoint: 'enter', source: 'https://chatgpt.com/' },
      { checkpoint: 'utm', source: 'utm_medium', target: 'newsletter' },
    ]), 'earned:ai:chatgpt');
  });

  it('acquisitionSource:other referrers are not acquisition', () => {
    assert.deepEqual(facets.acquisitionSource({
      events: [{ checkpoint: 'enter', source: 'https://www.google.com/' }],
    }), []);
    assert.equal(acquisition([
      { checkpoint: 'enter', source: 'https://www.google.com/' },
      { checkpoint: 'utm', source: 'utm_medium', target: 'newsletter' },
    ]), 'owned:email');
  });

  it('acquisitionSource:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('acquisitionSource', facets.acquisitionSource);

    assert.equal(d.facets.acquisitionSource.length, 0);
  });
});

describe('facets:enterSource', () => {
  it('enterSource:bare', () => {
    assert.deepEqual(facets.enterSource({ events: [{ checkpoint: 'enter', source: 'https://www.example.com/' }] }), ['https://www.example.com/']);
    assert.deepEqual(facets.enterSource({ events: [{ checkpoint: 'enter', source: 'https://www.google.com/' }] }), ['https://www.google.com/', 'search:google', 'search', '*:google']);
  });

  it('enterSource:normalizeUrl', () => {
    assert.deepEqual(facets.enterSource({ events: [{ checkpoint: 'enter', source: 'https://www.example.com/#' }] }), ['https://www.example.com/']);
    assert.deepEqual(facets.enterSource({ events: [{ checkpoint: 'enter', source: 'https://www.google.com/#' }] }), ['https://www.google.com/', 'search:google', 'search', '*:google']);
  });

  it('enterSource:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('enterSource', facets.enterSource);

    assert.equal(d.facets.enterSource.length, 44);

    assert.equal(d.facets.enterSource[0].value, 'search'); // all search engines
    assert.equal(d.facets.enterSource[1].value, 'search:google'); // google search
    assert.equal(d.facets.enterSource[2].value, '*:google'); // all google properties
    assert.equal(d.facets.enterSource[3].value, 'https://www.google.com/'); // that one specific google page
  });
});

describe('facets:mediaTarget', () => {
  it('mediaTarget:bare', () => {
    assert.deepEqual(facets.mediaTarget(
      {
        host: 'www.example.com',
        events: [{ checkpoint: 'viewmedia', target: 'https://www.example.com/image.png' }],
      },
    ), ['/image.png']);
    assert.deepEqual(facets.mediaTarget(
      {
        host: 'www.adobe.com',
        events: [{ checkpoint: 'viewmedia', target: 'https://www.example.com/image.png?query=string#fragment' }],
      },
    ), ['https://www.example.com/image.png']);
  });

  it('mediaTarget:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('mediaTarget', facets.mediaTarget);

    assert.equal(d.facets.mediaTarget.length, 320);
    assert.equal(d.facets.mediaTarget[0].value, '/media_1645e7a92e9f8448d45e8b999afa71315cc52690b.png');
  });
});

describe('facets:checkpointSource', () => {
  it('checkpointSource:bare', () => {
    assert.deepEqual(
      facetFns.checkpointSource('enter')({
        events: [{ checkpoint: 'enter', source: 'https://www.example.com' }],
      }),
      ['https://www.example.com'],
    );
  });

  it('checkpointSource:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('checkpointSource', facetFns.checkpointSource('enter'));

    assert.equal(d.facets.checkpointSource.length, 28);
    assert.equal(d.facets.checkpointSource[0].value, '(direct)');
  });
});

describe('facets:checkpointTarget', () => {
  it('checkpointTarget:bare', () => {
    assert.deepEqual(
      facetFns.checkpointTarget('click')({
        events: [{ checkpoint: 'click', target: 'https://www.example.com' }],
      }),
      ['https://www.example.com'],
    );
  });

  it('checkpointTarget:DataChunks', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('checkpointTarget', facetFns.checkpointTarget('click'));

    assert.equal(d.facets.checkpointTarget.length, 116);
    assert.equal(d.facets.checkpointTarget[0].value, 'https://www.aem.live/developer/block-collection');
  });
});

describe('facets:restoredHiddenTab', () => {
  const bundle = (id, events) => ({
    id, host: 'www.example.com', time: '2026-11-01T00:00:00.000Z', timeSlot: '2026-11-01T00:00:00.000Z', url: `https://www.example.com/${id}`, userAgent: 'bot:ai:chatgpt-agent', weight: 100, events,
  });
  const chunks = [{
    date: '2026-11-01',
    rumBundles: [
      // a visit with a click (addCalculatedProps is applied below)
      bundle('a', [{ checkpoint: 'enter', target: 'visible', source: '' }, { checkpoint: 'click' }]),
      // an internal navigation that viewed content
      bundle('b', [{ checkpoint: 'navigate', target: 'visible' }, ...Array(4).fill({ checkpoint: 'viewblock' })]),
      // restored hidden tabs
      bundle('c', [{ checkpoint: 'back_forward', target: 'hidden' }, { checkpoint: 'top', target: 'hidden' }]),
      bundle('d', [{ checkpoint: 'back_forward', target: 'hidden' }, { checkpoint: 'cwv-ttfb', value: 10 }]),
      // restored hidden, but shown later
      bundle('e', [{ checkpoint: 'back_forward', target: 'hidden' }, { checkpoint: 'viewmedia', target: 'https://www.example.com/a.png' }]),
    ].map(addCalculatedProps),
  }];

  it('restoredHiddenTab:bare', () => {
    assert.deepEqual(facets.restoredHiddenTab(chunks[0].rumBundles[2]), ['restored']);
    assert.deepEqual(facets.restoredHiddenTab(chunks[0].rumBundles[0]), []);
    assert.deepEqual(facets.restoredHiddenTab(chunks[0].rumBundles[4]), []);
    assert.deepEqual(
      chunks[0].rumBundles.map((b) => !!b.restoredHiddenTab),
      [false, false, true, true, false],
    );
  });

  it('restoredHiddenTab:DataChunks', () => {
    const d = new DataChunks();
    d.load(chunks);
    d.addSeries('pageViews', pageViews);
    d.addSeries('visits', visits);
    d.addSeries('engagement', engagement);
    d.addFacet('restoredHiddenTab', facets.restoredHiddenTab, 'some', 'none');

    d.filter = {};
    assert.deepEqual(d.facets.restoredHiddenTab.map(({ value, count }) => [value, count]), [['restored', 2]]);
    assert.equal(d.totals.pageViews.sum, 500);
    assert.equal(d.totals.visits.sum, 100);
    assert.equal(d.totals.engagement.sum, 200);

    // leave restored hidden tabs out of all series
    d.filter = { 'restoredHiddenTab!': ['restored'] };
    assert.equal(d.totals.pageViews.sum, 300);
    assert.equal(d.totals.visits.sum, 100);
    assert.equal(d.totals.engagement.sum, 200);

    // only restored hidden tabs
    d.filter = { restoredHiddenTab: ['restored'] };
    assert.equal(d.totals.pageViews.sum, 200);
    assert.equal(d.totals.visits.sum, 0);
    assert.equal(d.totals.engagement.sum, 0);
  });

  it('restoredHiddenTab:fixture', () => {
    const d = new DataChunks();
    d.load(testChunks);
    d.addSeries('pageViews', pageViews);
    d.addFacet('restoredHiddenTab', facets.restoredHiddenTab, 'some', 'none');

    const all = d.totals.pageViews.count;
    assert.equal(d.facets.restoredHiddenTab.length, 1);
    // 11 of the 969 bundles are hidden back_forward loads that were never shown or used
    const { count } = d.facets.restoredHiddenTab[0];
    assert.equal(count, 11);
    d.filter = { 'restoredHiddenTab!': ['restored'] };
    assert.equal(d.totals.pageViews.count, all - count);
  });
});
