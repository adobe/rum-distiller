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
import {
  reclassifyConsent, reclassifyAcquisition, classifyVisitAcquisition, scoreCWV,
  isRestoredHiddenTab,
} from './utils.js';
import { classifyReferrer } from './referrer.js';
/**
 * Personal agents, agent platforms and fetchers, keyed by the user agent class that
 * adobe/helix-rum-collector assigns. Keep this table in sync with the collector:
 * - `bot:ai:<subtype>` comes from the `AI` list in `src/bots.mjs`
 * - labels from the `Signature-Agent` header (`bot:ai:chatgpt-agent`, `bot:ai:meta-agent`,
 *   `bot:cloudflare-browser`, …) come from `SIGNATURE_AGENT_LABELS` in `src/utils.mjs`
 *
 * - `agent:` AI that opens a browser and does a task for a person
 * - `platform:` hosted browsers that run other companies' agents
 * - `fetcher:` fetches a page for a person's request, without a browser session
 *
 * Crawlers (`bot:ai:gptbot`, `bot:ai:meta-externalagent`, …) are not in this table.
 * @private
 */
const PERSONAL_AGENTS = new Map([
  ['bot:ai:chatgpt-agent', 'agent:chatgpt'],
  ['bot:ai:meta-agent', 'agent:meta'],
  ['bot:ai:claude-agent', 'agent:claude'],
  ['bot:ai:google-agent', 'agent:google'],
  // the collector names the label after Manus's user agent, `Manus-User`
  ['bot:ai:manus-user', 'agent:manus'],
  // Grok Bot signs as https://cursorusercontent.com, see adobe/helix-rum-collector#702
  ['bot:ai:grok-agent', 'agent:grok'],

  ['bot:ai:agentcore-browser', 'platform:agentcore'],
  ['bot:cloudflare-browser', 'platform:cloudflare'],

  ['bot:ai:chatgpt-user', 'fetcher:chatgpt'],
  ['bot:ai:claude-user', 'fetcher:claude'],
  ['bot:ai:perplexity-user', 'fetcher:perplexity'],
  ['bot:ai:mistralai-user', 'fetcher:mistral'],
  ['bot:ai:meta-externalfetcher', 'fetcher:meta'],
  // Parallel signs as https://shap-user.parallel.ai, see adobe/helix-rum-collector#705
  ['bot:ai:parallel-user', 'fetcher:parallel'],
]);

/**
 * Looks up the personal agent for a user agent class. Trailing segments such as a
 * `:webdriver` marker are ignored, so `bot:ai:chatgpt-agent:webdriver` is still ChatGPT.
 * @param {string} userAgent the user agent class, e.g. `bot:ai:chatgpt-agent`
 * @returns {string|undefined} the personal agent, e.g. `agent:chatgpt`
 * @private
 */
function lookupPersonalAgent(userAgent) {
  if (!userAgent || !userAgent.startsWith('bot:')) {
    return undefined;
  }
  const parts = userAgent.split(':');
  for (let i = parts.length; i > 1; i -= 1) {
    const agent = PERSONAL_AGENTS.get(parts.slice(0, i).join(':'));
    if (agent) {
      return agent;
    }
  }
  return undefined;
}

/**
  * @import {Bundle} from './distiller.js'
  */
export const facets = {
  /**
   * Extracts each of device type and operating system from
   * the simplified user agent string.
   *
   * Every prefix of the class is emitted. A trailing `webdriver` is a marker, not a
   * subtype, so `bot:monitoring:webdriver` also counts as `bot:webdriver`, and the
   * `bot:webdriver` value keeps every webdriver page view, whatever subtype it has.
   *
   * Since 2026-10-24 the collector reports webdriver browsers as `bot:webdriver`
   * instead of their bot subtype, so subtypes such as `bot:monitoring` drop on that
   * date. That is a reclassification, not a change in traffic, and the subtype cannot
   * be recovered for those page views. The `bot` total is not affected.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of device types and operating systems
   */
  userAgent: (bundle) => {
    const parts = bundle.userAgent.split(':');
    return parts.reduce((acc, _, i) => {
      acc.push(parts.slice(0, i + 1).join(':'));
      if (i > 1 && i === parts.length - 1 && parts[0] === 'bot' && parts[i] === 'webdriver') {
        acc.push('bot:webdriver');
      }
      return acc;
    }, []);
  },
  /**
   * Classifies page views by AI personal agents (`agent:chatgpt`), the platforms
   * that host other companies' agents (`platform:cloudflare`) and the fetchers that
   * load a page on a person's request without a browser (`fetcher:perplexity`).
   * Like `userAgent`, each prefix is returned, so `agent` counts all personal agents.
   * Page views from anything else, humans and crawlers included, have no value.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} the personal agent and its type, e.g. `['agent', 'agent:chatgpt']`
   */
  personalAgent: (bundle) => {
    const agent = lookupPersonalAgent(bundle.userAgent);
    if (!agent) {
      return [];
    }
    return [agent.split(':')[0], agent];
  },
  /**
   * Extracts the path from the URL and removes potential PII such as
   * ids, hashes, and other encoded data.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string} the path of the URL
   */
  url: (bundle) => {
    if (bundle.domain) return bundle.domain;
    const u = new URL(bundle.url);
    u.pathname = u.pathname.split('/')
      .map((segment) => {
        // only numbers and longer than 5 characters: probably an id, censor it
        if (segment.length >= 5 && /^\d+$/.test(segment)) {
          // do not censor numeric paths that start with the current year
          // or any of the previous 5 years (for 6 years in total)
          // these are not likely to be sensitive
          const currentYear = new Date().getFullYear();
          const isRecentYear = Array.from({ length: 6 }, (_, i) => currentYear - i)
            .some((year) => segment.startsWith(String(year)));
          if (isRecentYear) {
            return segment;
          }
          return '<number>';
        }
        // only hex characters and longer than 8 characters: probably a hash, censor it
        if (segment.length >= 8 && /^[0-9a-f]+$/i.test(segment)) {
          return '<hex>';
        }
        // base64 encoded data, censor it
        if (segment.length > 32 && /^[a-zA-Z0-9+/]+={0,2}$/.test(segment)) {
          return '<base64>';
        }
        // probable UUID, censor it
        if (segment.length > 35 && /^[0-9a-f-]+$/.test(segment)) {
          return '<uuid>';
        }

        // if segment is longer than 60 characters, requirement is:
        // - only letters, digits, dashes, and underscores
        // - at least 3 dashes or underscores as separators
        const s = segment.replace(/_/g, '-'); //  convience to shorten regexes (\w contains _)
        if (s.length > 60 && !(/^[\s\w-.]+$/.test(s) && /^([\d\w]+-){3}/g.test(s))) {
          return '...';
        }
        return segment;
      }).join('/');
    return u.toString();
  },
  plainURL: (bundle) => {
    if (bundle.domain) return bundle.domain;
    const u = new URL(bundle.url);
    u.search = '';
    u.hash = '';
    u.username = '';
    u.password = '';
    return u.toString();
  },
  /**
   * Extracts the checkpoints from the bundle. Each checkpoint
   * that occurs at least once in the bundle is returned as a facet
   * value.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of checkpoints
   */
  checkpoint: (bundle) => Array.from(bundle.events
    .map(reclassifyConsent)
    .map(reclassifyAcquisition)
    .reduce((acc, evt) => {
      acc.add(evt.checkpoint);
      return acc;
    }, new Set())),
  /**
   * Classifies the bundle according to the Core Web Vitals metrics.
   * For each metric in `LCP`, `CLS`, and `INP`, the score is calculated
   * as `good`, `needs improvement`, or `poor`.
   * The result is a list of the form `[goodLCP, niCLS, poorINP]`
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of CWV metrics
   */
  vitals: (bundle) => {
    const cwv = ['cwvLCP', 'cwvCLS', 'cwvINP'];
    return cwv
      .filter((metric) => bundle[metric])
      .map((metric) => scoreCWV(bundle[metric], metric.toLowerCase().slice(3)) + metric.slice(3));
  },
  /**
   * Extracts the target of the Largest Contentful Paint (LCP) event from the bundle.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of LCP targets
   */
  lcpTarget: (bundle) => bundle.events
    .filter((evt) => evt.checkpoint === 'cwv-lcp')
    .map((evt) => evt.target)
    .filter((target) => target),

  /**
   * Extracts the source of the Largest Contentful Paint (LCP) event from the bundle.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of LCP sources
   */
  lcpSource: (bundle) => bundle.events
    .filter((evt) => evt.checkpoint === 'cwv-lcp')
    .map((evt) => evt.source)
    .filter((source) => source),

  /**
   * Extracts the acquisition source from the bundle. As acquisition sources
   * can be strings like `paid:video:youtube`, each of `paid`, `paid:video`,
   * and `paid:video:youtube` are returned as separate values.
   * Paid tags win over AI assistants, which are recognized by tag or referrer,
   * see `classifyVisitAcquisition`.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of acquisition sources
   */
  acquisitionSource: (bundle) => {
    const acquisition = classifyVisitAcquisition(bundle.events);
    if (!acquisition) {
      return [];
    }
    const source = acquisition.split(':');
    return source
      .map((_, i) => source.slice(0, i + 1).join(':'))
      .filter((s) => s);
  },
  /**
   * Classifies the referrer page of the enter event.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of referrer classifications, following the pattern:
   * - the original source URL
   * - the type and vendor of the referrer, e.g. `search:google`
   * - the type of the referrer, e.g. `search`
   * - the vendor of the referrer, regardless of type, e.g. `*:google`
   */
  enterSource: (bundle) => bundle.events
    .filter((evt) => evt.checkpoint === 'enter')
    .map((evt) => evt.source)
    .filter((source) => source)
    .map((source) => {
      try {
        const url = new URL(source);
        url.hash = ''; // Remove the hash
        return url.href;
      } catch (e) {
        // eslint-disable-next-line no-console
        // console.error(`Invalid URL: ${source}`);
        return null;
      }
    })
    .filter((source) => source)
    .map((source) => {
      const referrerClass = classifyReferrer(source);
      return referrerClass ? [
        source,
        `${referrerClass.type}:${referrerClass.vendor}`,
        referrerClass.type,
        `*:${referrerClass.vendor}`,
      ] : source;
    })
    .flat(),

  /**
   * Flags restored hidden tabs: pages that the browser loaded from its history
   * into a background tab and that nobody looked at or used, see
   * `isRestoredHiddenTab`. They count as page views, but never as visits or
   * engagement, so they dilute engagement per page view. Register the facet with
   * a negative combiner, e.g. `addFacet('restoredHiddenTab',
   * facets.restoredHiddenTab, 'some', 'none')`, and filter with
   * `{ 'restoredHiddenTab!': ['restored'] }` to leave them out of all series.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} `['restored']` for a restored hidden tab, otherwise
   * an empty list
   */
  restoredHiddenTab: (bundle) => (isRestoredHiddenTab(bundle) ? ['restored'] : []),

  /**
   * Extracts the target of the media view event from the bundle. This
   * is typically the URL of an image or video, and the URL is stripped
   * of query parameters, hash, user, and password.
   * @param {Bundle} bundle the bundle of sampled rum events
   * @returns {string[]} a list of media targets
   */
  mediaTarget: (bundle) => bundle.events
    .filter((evt) => evt.checkpoint === 'viewmedia')
    .map((evt) => evt.target)
    .filter((target) => target)
    .map((target) => {
      const u = new URL(target, bundle.url);
      // strip query params, hash, and user/pass
      u.search = '';
      u.hash = '';
      u.username = '';
      u.password = '';
      if (u.hostname === bundle.host) {
        // relative URL is enough
        return u.pathname;
      }
      return u.toString();
    }),
};

/**
 * A facet function takes a bundle and returns an array of facet values.
 * @typedef {function} FacetFn
 * @param {Bundle} bundle The bundle to process
 * @returns {string[]} Array of facet values
 */

/**
 * A collection of facet factory functions. Each function takes one or more
 * parameters and returns a facet function according to the parameters.
 */
export const facetFns = {
  /**
   * Returns a function that creates a facet function for the source of the given
   * checkpoint.
   * @return {FacetFn} - a facet function
   * @param {string} cp - the checkpoint
   */
  checkpointSource: (cp) => (bundle) => Array.from(
    bundle.events
      .map(reclassifyConsent)
      .filter((evt) => evt.checkpoint === cp)
      .filter(({ source }) => source) // filter out empty sources
      .reduce((acc, { source }) => {
        acc.add(source);
        return acc;
      }, new Set()),
  ),
  /**
   * Returns a function that creates a facet function for the target of the given
   * checkpoint.
   * @param {string} cp the checkpoint
   * @returns {FacetFn} a facet function
   */
  checkpointTarget: (cp) => (bundle) => Array.from(
    bundle.events
      .map(reclassifyConsent)
      .filter((evt) => evt.checkpoint === cp)
      .filter(({ target }) => target) // filter out empty targets
      .reduce((acc, { target }) => {
        acc.add(target);
        return acc;
      }, new Set()),
  ),
};
