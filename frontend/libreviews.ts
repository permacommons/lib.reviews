import $ from './lib/jquery.js';
import 'jquery-powertip';
import 'jquery-modal';
import './styles/vendor.css';
import './styles/style.css';
import type { EditorView } from 'prosemirror-view';
import Autocomplete from './lib/ac.js';
import initializeSisyphus from './lib/sisyphus.js';

/**
 * Options for message parameterization.
 */
export interface MessageOptions {
  /**
   * Access key to append to the message.
   */
  accessKey?: string;
  /**
   * Single string parameter for %s placeholders.
   */
  stringParam?: string | number;
  /**
   * Multiple ordered string parameters for %1$s, %2$s, etc.
   */
  stringParams?: Array<string | number>;
  /**
   * Single numeric parameter for %d placeholders.
   */
  numberParam?: number;
  /**
   * Multiple ordered numeric parameters for %1$d, %2$d, etc.
   */
  numberParams?: number[];
}

/**
 * Multi-language string object.
 */
export interface MLString {
  [languageCode: string]: string;
}

/**
 * Search suggestion result from the API.
 */
export interface SearchSuggestion {
  title: string;
  urlID: string;
  description?: string;
  language?: string;
}

/**
 * API response from the thing suggestion endpoint.
 */
export interface SuggestResponse {
  results?: Record<
    string,
    Array<{
      _id: string;
      text: string;
      urlID: string;
      description?: MLString;
    }>
  >;
}

/**
 * Active rich text editors by ID.
 */
export interface RichTextEditorHandle {
  editorView?: EditorView;
  enterFullScreen?: () => void;
  exitFullScreen?: () => void;
  nuke?: () => void;
  reRender: () => void;
}

export interface ActiveRTEs {
  [editorId: string]: RichTextEditorHandle;
}

/**
 * Public API exposed by libreviews.
 */
export interface LibreviewsAPI {
  msg: typeof msg;
  resolveString: typeof resolveString;
  getLanguageIDSpan: typeof getLanguageIDSpan;
  trimInput: typeof trimInput;
  setupPasswordReveal: typeof setupPasswordReveal;
  enableRequiredGroup: typeof enableRequiredGroup;
  disableRequiredGroup: typeof disableRequiredGroup;
  repaintFocusedHelp: typeof repaintFocusedHelp;
  addHelpListeners: typeof addHelpListeners;
  updateContentClickHandlers: typeof updateContentClickHandlers;
  validateURL: typeof validateURL;
  urlHasSupportedProtocol: typeof urlHasSupportedProtocol;
  activeRTEs: ActiveRTEs;
}

let initialized = false;

initializeSisyphus();

/**
 * Retrieves a localized message from the global config by key, with optional
 * parameter substitution.
 *
 * @param messageKey - Key for the message in the global config.messages object
 * @param options - Optional parameters for interpolation and access keys
 * @returns The formatted message string, or ?messageKey? if not found
 */
export function msg(messageKey: string, options?: MessageOptions): string {
  if (!window.config || !window.config.messages || !window.config.messages[messageKey])
    return `?${messageKey}?`;

  let rv = window.config.messages[messageKey];

  if (typeof options !== 'object') return rv;

  const { accessKey, stringParam, stringParams, numberParam, numberParams } = options;

  if (stringParam !== undefined) rv = processSingleParam(rv, 's', String(stringParam));

  if (Array.isArray(stringParams)) rv = processOrderedParams(rv, 's', stringParams);

  if (numberParam !== undefined) rv = processSingleParam(rv, 'd', Number(numberParam));

  if (Array.isArray(numberParams)) rv = processOrderedParams(rv, 'd', numberParams);

  if (accessKey && window.config.messages && window.config.messages['accesskey'])
    rv += '\n' + window.config.messages['accesskey'].replace('%s', accessKey);

  return rv;

  function processSingleParam(str: string, typeStr: string, param: string | number): string {
    return str.replace(`%${typeStr}`, String(param));
  }

  function processOrderedParams(
    str: string,
    typeStr: string,
    paramArr: Array<string | number>
  ): string {
    paramArr.forEach((orderedParam, index) => {
      index++;
      str = str.replace(new RegExp(`%${index}\\$${typeStr}`, 'g'), String(orderedParam));
    });
    return str;
  }
}

/**
 * Resolves a multi-language string to a single language, preferring the
 * specified language but falling back to English, then any available language.
 *
 * @param lang - Preferred language code
 * @param strObj - Multi-language string object
 * @returns Resolved string or undefined if object is empty
 */
export function resolveString(lang: string, strObj?: MLString): string | undefined {
  if (strObj === undefined) return undefined;

  // Try the requested language
  if (typeof strObj[lang] === 'string' && strObj[lang] !== '') return strObj[lang];

  // Try fallback languages (English and undetermined)
  const fallbacks = ['en', 'und'];
  for (let fallback of fallbacks) {
    if (typeof strObj[fallback] === 'string' && strObj[fallback] !== '') return strObj[fallback];
  }

  // Last resort: try any available language
  for (let k in strObj) {
    if (typeof strObj[k] === 'string' && strObj[k] !== '') return strObj[k];
  }

  return undefined;
}

/**
 * Creates a styled language identifier badge for a given language code.
 *
 * @param lang - ISO language code
 * @returns jQuery element containing the language badge
 */
export function getLanguageIDSpan(lang: string): JQuery<HTMLSpanElement> {
  if (typeof lang !== 'string') throw new Error('Need valid language identifier.');

  let title = msg(`language ${lang} composite name`);
  return $(`<span class="language-identifier" title="${title}">`)
    .text(lang.toUpperCase())
    .prepend(
      '<span class="fa fa-fw fa-globe language-identifier-icon">&nbsp;</span>'
    ) as JQuery<HTMLSpanElement>;
}

/**
 * Trims whitespace from the value of an input or textarea element.
 * Intended as a jQuery event handler bound with `this` context.
 */
export function trimInput(this: HTMLInputElement | HTMLTextAreaElement): void {
  this.value = this.value.trim();
}

/**
 * Enables a group of required field indicators and marks inputs as required.
 *
 * @param groupID - Data attribute value identifying the required group
 */
export function enableRequiredGroup(groupID: string): void {
  $(`span[data-required-indicator-group="${groupID}"]`).addClass('required').removeClass('hidden');
  $(`[data-required-input-group="${groupID}"]`).attr('data-required', '');
}

/**
 * Disables a group of required field indicators and removes required status.
 *
 * @param groupID - Data attribute value identifying the required group
 */
export function disableRequiredGroup(groupID: string): void {
  $(`span[data-required-indicator-group="${groupID}"]`).addClass('hidden').removeClass('required');
  $(`[data-required-input-group="${groupID}"]`).removeAttr('data-required');
}

/**
 * Repaints the help text for the currently focused input element.
 * Used to adjust positioning after DOM mutations.
 */
export const repaintFocusedHelp = (): void => {
  let $focused = $(':focus');
  if (!$focused.length) return;

  let id = $focused.attr('data-acts-as') || $focused[0].id;
  if (id && $(`[data-help-for=${id}]`).length) showInputHelp.apply($focused[0]);
};

/**
 * Attaches focus/blur listeners and mutation observers to display contextual
 * help for an input field.
 *
 * @param $input - jQuery-wrapped input or textarea element
 */
export function addHelpListeners($input: JQuery<HTMLElement>): void {
  $input.focus(showInputHelp);
  $input.blur(hideInputHelp);
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(repaintFocusedHelp).observe($input[0], {
      attributes: true,
      attributeFilter: ['style'],
    });
  }
}

/**
 * Re-attaches click handlers for content warning toggles.
 */
export const updateContentClickHandlers = (): void => {
  $('summary.content-warning-notice').click(toggleDangerousContent);
};

/**
 * Validates a URL using a comprehensive regex pattern.
 *
 * @param url - URL string to validate
 * @returns True if the URL is valid
 */
export function validateURL(url: string): boolean {
  const urlRegex =
    /^(https?|ftp):\/\/(((([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(%[\da-f]{2})|[!$&'()*+,;=]|:)*@)?(((\d|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])\.(\d|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])\.(\d|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])\.(\d|[1-9]\d|1\d\d|2[0-4]\d|25[0-5]))|((([a-z]|\d|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(([a-z]|\d|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])*([a-z]|\d|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])))\.)+(([a-z]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(([a-z]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])*([a-z]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])))\.?)(:\d*)?)(\/((([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(%[\da-f]{2})|[!$&'()*+,;=]|:|@)+(\/(([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(%[\da-f]{2})|[!$&'()*+,;=]|:|@)*)*)?)?(\?((([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(%[\da-f]{2})|[!$&'()*+,;=]|:|@)|[\uE000-\uF8FF]|\/|\?)*)?(#((([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(%[\da-f]{2})|[!$&'()*+,;=]|:|@)|\/|\?)*)*$/i;
  return urlRegex.test(url);
}

/**
 * Checks if a URL begins with a supported protocol (http, https, or ftp).
 *
 * @param url - URL string to check
 * @returns True if the URL has a supported protocol
 */
export function urlHasSupportedProtocol(url: string): boolean {
  let protocolRegex = /^(https?|ftp):\/\//;
  return protocolRegex.test(url);
}

/**
 * Toggles visibility of dangerous content with slide animation.
 * Handler for content warning notices.
 */
function toggleDangerousContent(this: HTMLElement, event: JQuery.Event): void {
  if ($(this).parent().is('[open]')) {
    $(this)
      .next('.dangerous-content')
      .slideUp(200, () => {
        $(this).parent().removeAttr('open');
      });
  } else {
    $(this).parent().attr('open', '');
    $(this).next('.dangerous-content').slideDown(200);
  }
  event.preventDefault();
}

/**
 * Initializes the autocomplete widget for the global search input.
 */
function setupSearch(): void {
  const inputEl = $('#search-input')[0] as HTMLInputElement;
  let ac = new Autocomplete(inputEl, null, requestFn, null, rowFn, triggerFn);
  ac.delay = 0;

  // Store reference for potential manual initialization
  (inputEl as any)._autocomplete = ac;

  // If input is already focused (user started typing before JS loaded),
  // manually mount and trigger search for current value
  if (document.activeElement === inputEl) {
    ac.mount();
    if (inputEl.value) {
      ac.inputHandler();
    }
  }

  function triggerFn(result: SearchSuggestion | null, event?: Event): void {
    if (!result || !result.urlID) return;

    if (event && typeof (event as Event).preventDefault === 'function') event.preventDefault();

    window.location.href = `/${result.urlID}`;
  }

  function rowFn(this: Autocomplete, row: SearchSuggestion): HTMLDivElement {
    const $row = $('<div>');

    const $primary = $('<span>')
      .addClass(this.getCSS('PRIMARY_SPAN'))
      .append(
        $(
          Autocomplete.createMatchTextEls(
            this.value,
            row[this.primaryTextKey as keyof SearchSuggestion] as string
          )
        )
      )
      .appendTo($row);

    if (row.language)
      $primary.append(getLanguageIDSpan(row.language).addClass('language-identifier-search-row'));

    if (row.description) {
      $('<span>').addClass(this.getCSS('SECONDARY_SPAN')).text(row.description).appendTo($row);
    }

    return $row[0] as HTMLDivElement;
  }

  function requestFn(this: Autocomplete, query: string): void {
    let time = Date.now();
    this.latestQuery = time;
    this.results = [];
    query = query.trim();
    if (query) {
      $.get(`/api/suggest/thing/${encodeURIComponent(query)}`).done((res: SuggestResponse) => {
        if (this.latestQuery !== undefined && time < this.latestQuery) return;

        this.results = [];
        if (res.results) {
          let seenIDs: string[] = [];

          const { results } = res;
          let processLabelKey = (labelKey: string, labelLanguage: string) => {
            for (let label of results[labelKey] ?? []) {
              if (seenIDs.indexOf(label._id) !== -1) continue;
              seenIDs.push(label._id);

              let suggestion: SearchSuggestion = {
                title: label.text,
                urlID: label.urlID,
                description: resolveString(window.config?.language || 'en', label.description),
              };
              if (labelLanguage !== window.config?.language) suggestion.language = labelLanguage;

              this.results.push(suggestion);
            }
            Reflect.deleteProperty(results, labelKey);
          };

          let myLabelKey = `labels-${window.config?.language || 'en'}`;
          if (Array.isArray(res.results[myLabelKey]) && res.results[myLabelKey].length)
            processLabelKey(myLabelKey, window.config?.language || 'en');

          for (let labelKey in res.results) {
            let labelLanguage = (labelKey.match(/labels-(.*)/) || [])[1];
            if (!labelLanguage) continue;
            processLabelKey(labelKey, labelLanguage);
          }
        }
        this.render();
      });
    } else {
      this.render();
    }
  }
}

/**
 * Displays contextual help for a focused input element.
 * Handler bound with `this` context to the input element.
 */
function showInputHelp(this: HTMLElement): void {
  let id = $(this).attr('data-acts-as') || this.id;
  $('.help-text').hide();
  $(`#${id}-help`).show();

  if ($(`label[for=${id}]`)[0]) {
    let posHelp;
    let posLabel;
    posLabel = $(`label[for=${id}]`)[0].getBoundingClientRect();
    posHelp = $(`#${id}-help`)[0].getBoundingClientRect();

    let maxRight: number | undefined;
    $(this)
      .parents('form')
      .find('input,textarea')
      .each(function () {
        let eleRight = this.getBoundingClientRect().right;
        if (maxRight === undefined || maxRight < eleRight) maxRight = eleRight;
      });

    if (
      posHelp.left > posLabel.right &&
      document.body.clientWidth >= Math.ceil(posLabel.width) + Math.ceil(posHelp.width) + 5
    ) {
      let newTopPos = Math.floor(window.scrollY) + Math.floor(posLabel.top);
      let newLeftPos = maxRight! + 5;
      let style = `position:absolute;top:${newTopPos}px;display:inline-block;left:${newLeftPos}px;`;
      $(`#${id}-help`).attr('style', style);
    } else {
      $(`#${id}-help`).attr('style', 'display:inline-block;');
    }
  }
}

/**
 * Hides contextual help when an input loses focus, unless the help text
 * itself is being hovered.
 * Handler bound with `this` context to the input element.
 */
function hideInputHelp(this: HTMLElement): void {
  let id = $(this).attr('data-acts-as') || this.id;
  if (!$('.help-text:hover').length) $(`#${id}-help`).hide();
}

/**
 * Adds password reveal toggle functionality to password inputs.
 */
function setupPasswordReveal(): void {
  const showLabel = msg('show password');
  const hideLabel = msg('hide password');

  $('.password-reveal-toggle').on('click', function () {
    const toggle = $(this);
    const input = toggle.siblings('input[type="password"], input[type="text"]').first();
    if (!input.length) return;

    const isHidden = input.attr('type') === 'password';
    const nextType = isHidden ? 'text' : 'password';
    input.attr('type', nextType);
    const label = isHidden ? hideLabel : showLabel;
    const icon = toggle.find('.fa');

    // Toggle icon between eye and eye-slash
    if (isHidden) {
      icon.removeClass('fa-eye').addClass('fa-eye-slash');
    } else {
      icon.removeClass('fa-eye-slash').addClass('fa-eye');
    }

    // Update text content (after the icon span)
    const iconHTML = icon.prop('outerHTML');
    toggle.html(iconHTML + label);
    toggle.attr('aria-label', label);
    toggle.attr('aria-pressed', String(isHidden));
    input.trigger('focus');
  });
}

/**
 * Sets a cookie with the given name, value, and expiration days.
 */
function setCookie(name: string, value: string, days: number): void {
  let expires = '';
  if (days) {
    const date = new Date();
    date.setTime(date.getTime() + days * 24 * 60 * 60 * 1000);
    expires = '; expires=' + date.toUTCString();
  }
  document.cookie = name + '=' + (value || '') + expires + '; path=/';
}

/**
 * Applies the theme by setting the data-theme attribute on the document element.
 */
function applyTheme(theme: string): void {
  if (theme === 'system') {
    // Remove the data-theme attribute to let CSS prefers-color-scheme handle it
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
  }
  applyThemeLogo(theme);
}

/**
 * Update the logo to match the current theme.
 */
function applyThemeLogo(theme: string): void {
  const $homeLink = $('#home-link');
  const logoAlt = $('#logo').attr('alt') || 'lib.reviews';

  if (theme === 'dark') {
    $homeLink.html(`<img src="/static/img/logo-dark.svg" id="logo" alt="${logoAlt}">`);
  } else if (theme === 'light') {
    $homeLink.html(`<img src="/static/img/logo.svg" id="logo" alt="${logoAlt}">`);
  } else {
    // System preference - use picture element with media query
    $homeLink.html(
      `<picture><source srcset="/static/img/logo-dark.svg" media="(prefers-color-scheme: dark)"><img src="/static/img/logo.svg" id="logo" alt="${logoAlt}"></picture>`
    );
  }
}

/**
 * Sets up tab switching functionality for any tabbed interfaces on the page.
 */
function setupTabs(): void {
  const tabs = document.querySelectorAll('.tab-button');
  const tabContents = document.querySelectorAll('.tab-content');
  const tabLinks = document.querySelectorAll('[data-tab-link]');

  if (tabs.length === 0) return;

  // Hide all tab contents except the first active one
  tabContents.forEach((content, index) => {
    if (index > 0) {
      content.classList.remove('active');
    }
  });

  // Tab switching
  tabs.forEach(button => {
    button.addEventListener('click', () => {
      const tabName = (button as HTMLElement).dataset.tab;
      if (!tabName) return;

      tabs.forEach(btn => btn.classList.remove('active'));
      button.classList.add('active');

      tabContents.forEach(content => content.classList.remove('active'));
      const activeContent = document.getElementById(`${tabName}-tab`);
      if (activeContent) activeContent.classList.add('active');

      // Show/hide corresponding tab links (e.g., "View all" links)
      tabLinks.forEach(link => {
        const linkTab = (link as HTMLElement).dataset.tabLink;
        if (linkTab === tabName) {
          link.classList.remove('hidden');
        } else {
          link.classList.add('hidden');
        }
      });
    });
  });
}

/**
 * Sets up auto-scroll behavior for collapsible review excerpts.
 * When a user collapses an expanded review, smoothly scrolls to the
 * top of the review to prevent disorientation.
 * Also auto-expands reviews when text is selected (mainly so we do
 * not break Ctrl+F by collapsing reviews).
 */
function setupReviewExcerptScroll(): void {
  $('.review-excerpt-toggle').on('change', function () {
    const checkbox = this as HTMLInputElement;

    // Only scroll when collapsing (checked -> unchecked)
    if (!checkbox.checked) {
      // Find the parent review container
      const reviewId = checkbox.id.replace('excerpt-toggle-', '');
      const $review = $(`#review-${reviewId}`);

      if ($review.length) {
        // Smooth scroll to the top of the review with a small offset
        const offset = $review.offset();
        if (offset) {
          $('html, body').animate(
            {
              scrollTop: offset.top - 20, // 20px offset from top for breathing room
            },
            400 // 400ms animation duration
          );
        }
      }
    }
  });

  // Auto-expand reviews when find-in-page (Ctrl+F) highlights text inside them
  document.addEventListener('selectionchange', () => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    // Check if the selection is not empty
    const selectedText = selection.toString();
    if (!selectedText || selectedText.trim().length === 0) return;

    // Get the node containing the selection
    const range = selection.getRangeAt(0);
    const container = range.commonAncestorContainer;

    // Find if this selection is inside a collapsed review excerpt
    const $excerptText = $(container).closest('.review-excerpt-text');
    if ($excerptText.length) {
      const $toggle = $excerptText.siblings('.review-excerpt-toggle');

      // If the review is collapsed, expand it
      if ($toggle.length && !$toggle.prop('checked')) {
        $toggle.prop('checked', true);
      }
    }
  });
}

/**
 * Sets up the theme switcher in the footer.
 */
function setupThemeSwitcher(): void {
  // Read theme from window.config (set server-side from user preference or cookie)
  const currentTheme = window.config?.userThemePreference || 'system';
  applyTheme(currentTheme);

  // Update active state
  $('.theme-pill').removeClass('theme-pill-active');
  $(`.theme-pill[data-theme-option="${currentTheme}"]`).addClass('theme-pill-active');

  // Check if user is logged in
  const isLoggedIn = Boolean(window.config?.userID);

  // Handle theme switching
  $('.theme-pill').on('click', function (e) {
    e.preventDefault();

    // Don't do anything if clicking the already-active pill
    if ($(this).hasClass('theme-pill-active')) {
      return;
    }

    const newTheme = $(this).attr('data-theme-option');
    if (newTheme) {
      applyTheme(newTheme);

      // Update active state
      $('.theme-pill').removeClass('theme-pill-active');
      $(this).addClass('theme-pill-active');

      // If logged in, save to database; otherwise use cookie
      if (isLoggedIn) {
        $.ajax({
          type: 'POST',
          url: '/api/actions/set-preference',
          data: JSON.stringify({ preferenceName: 'theme', value: newTheme }),
          contentType: 'application/json',
          dataType: 'json',
        }).catch(error => {
          console.error('Failed to save theme preference:', error);
        });
      } else {
        setCookie('theme', newTheme, 365);
      }
    }
  });
}

/**
 * Adds custom jQuery plugin methods for form validation and UI patterns.
 */
function initializePlugins(): void {
  $.fn.getEmptyInputs = function () {
    return this.filter(function () {
      const { value } = this as HTMLInputElement;
      return value === undefined || String(value) === '';
    });
  };

  $.fn.highlightLabels = function (indicatorSelector?: string) {
    if (!indicatorSelector) indicatorSelector = 'span.required';

    this.each(function () {
      $(`label[for="${this.id}"] ${indicatorSelector}`).show();
    });

    return this;
  };

  $.fn.attachRequiredFieldHandler = function (options) {
    if (!options) options = {};

    let indicatorSelector = options.indicatorSelector || 'span.required';
    let requiredFieldsMessage = options.requiredFieldMessage || '#required-fields-message';
    let formErrorMessage = options.formErrorMessage || '#form-error-message';
    let formSelector = options.formSelector ? options.formSelector + ' ' : '';
    let validationErrorSelector =
      options.validationErrorSelector || `${formSelector}.validation-error:visible`;
    let cb = options.callback;

    this.click(requiredFieldHandler);

    function requiredFieldHandler(this: HTMLElement, event: JQuery.ClickEvent) {
      $(
        `${formSelector}${requiredFieldsMessage},${formSelector}${formErrorMessage},${formSelector}label ${indicatorSelector}`
      ).hide();

      let $emptyFields = $(
        `${formSelector}input[data-required],${formSelector}textarea[data-required],${formSelector}select[data-required]`
      )
        .getEmptyInputs()
        .highlightLabels();

      if ($emptyFields.length) {
        $(requiredFieldsMessage).show();
        event.preventDefault();
        return;
      }

      if ($(validationErrorSelector).length > 0) {
        $(formErrorMessage).show();
        event.preventDefault();
        return;
      }

      if (cb) cb.call(this, event);
    }

    return this;
  };

  $.fn.lockTab = function () {
    const $inputs = this.find('select, input, textarea, button, a, [data-focusable]').filter(
      ':visible'
    );
    const $firstInput = $inputs.first();
    const $lastInput = $inputs.last();

    $firstInput.focus();

    $lastInput.on('keydown', e => {
      if (e.which === 9 && !e.shiftKey) {
        e.preventDefault();
        $firstInput.focus();
      }
    });

    $firstInput.on('keydown', e => {
      if (e.which === 9 && e.shiftKey) {
        e.preventDefault();
        $lastInput.focus();
      }
    });

    return this;
  };

  $.fn.toggleSwitcher = function () {
    let $from = this.find('.switcher-option.switcher-option-selected'),
      $to = this.find('.switcher-option').not('.switcher-option-selected');

    $from
      .removeClass('switcher-option-selected')
      .addClass('switcher-option-selectable')
      .find('.switcher-selected-indicator')
      .addClass('hidden');

    $to
      .removeClass('switcher-option-selectable')
      .addClass('switcher-option-selected')
      .find('.switcher-selected-indicator')
      .removeClass('hidden');

    return this;
  };

  $.fn.conditionalSwitcherClick = function (
    eventHandler: (this: HTMLElement, event: JQuery.TriggeredEvent) => void
  ) {
    this.click(function (event) {
      if ($(this).hasClass('switcher-option-selected')) return false;
      $(this).parent().toggleSwitcher();
      eventHandler.call(this, event);
    });

    return this;
  };
}

/**
 * Initializes the libreviews frontend library with all event handlers,
 * plugins, and UI enhancements. Safe to call multiple times; will only
 * initialize once.
 *
 * @returns The public libreviews API
 */
function initializeLibreviews(): LibreviewsAPI {
  if (initialized) return libreviews;

  initializePlugins();
  initializeSisyphus();

  $('input[type="radio"][data-enable-required-group]').focus(function () {
    enableRequiredGroup($(this).attr('data-enable-required-group')!);
  });

  $('input[type="radio"][data-disable-required-group]').focus(function () {
    disableRequiredGroup($(this).attr('data-disable-required-group')!);
  });

  $('button[data-dismiss-element]').click(function (event) {
    let id = $(this).attr('data-dismiss-element');
    $(`#${id}`).fadeOut(200);
    event.preventDefault();
  });

  $('button[data-suppress-notice]').click(function (event) {
    let id = $(this).attr('data-suppress-notice');
    $.ajax({
      type: 'POST',
      url: '/api/actions/suppress-notice',
      data: JSON.stringify({
        noticeType: id,
      }),
      contentType: 'application/json',
      dataType: 'json',
    })
      .done(() => {
        $(`#${id}`).fadeOut(200);
      })
      .fail(() => {
        $('#generic-action-error').removeClass('hidden');
      });
    event.preventDefault();
  });

  $('button[data-check-required]').attachRequiredFieldHandler();

  $<HTMLInputElement | HTMLTextAreaElement>(
    'input[data-auto-trim],textarea[data-auto-trim]'
  ).change(trimInput);

  setupPasswordReveal();

  $('.expand-link').click(function () {
    let target = $(this).attr('data-target');
    if (target) {
      let toggleText = $(this).attr('data-toggle-text');
      let $target = $(`#${target}`);
      $(this).find('.expand-icon').toggleClass('fa-chevron-down');
      $(this).find('.expand-icon').toggleClass('fa-chevron-up');
      $target.slideToggle(200, () => {
        if (toggleText) {
          let oldToggleText = $(this).find('.expand-label').text();
          $(this).find('.expand-label').text(toggleText);
          $(this).attr('data-toggle-text', oldToggleText);
        }
      });
    }
  });

  $('.expand-link').keyup(e => {
    if (e.which == 13) $('.expand-link').trigger('click');
  });

  if ($('[data-help-for]').length) {
    $('[data-help-for]').each(function () {
      let inputID = $(this).attr('data-help-for');
      let $input = $(`#${inputID}`) as JQuery<HTMLInputElement | HTMLTextAreaElement>;
      addHelpListeners($input);
    });

    $(window).resize(repaintFocusedHelp);
  }

  $('[data-show]').focus(function () {
    $(`#${$(this).attr('data-show')}`).slideDown(200);
  });

  $('[data-hide]').focus(function () {
    $(`#${$(this).attr('data-hide')}`).slideUp(200);
  });

  $('[data-focus]').focus();

  $('[data-powertip]').attr('title', '').powerTip({
    placement: 's',
    smartPlacement: true,
    mouseOnToPopup: true,
  });

  $('[data-copy]').click(function () {
    let copySourceID = $(this).attr('data-copy');
    let copySource = $(`#${copySourceID}`)[0];

    let range = document.createRange();
    range.selectNode(copySource);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    try {
      document.execCommand('copy');
    } catch {
      console.error('Copying not supported in your browser.');
    }
  });

  updateContentClickHandlers();

  if ($('#search-input').length) setupSearch();

  if ($('#theme-switcher').length) setupThemeSwitcher();

  if ($('.tabs').length) setupTabs();

  if ($('.review-excerpt-toggle').length) setupReviewExcerptScroll();

  console.log(
    '\n' +
      '    ___ __\n' +
      '   / (_) /_    ________ _   __(_)__ _      _______\n' +
      '  / / / __ \\  / ___/ _ \\ | / / / _ \\ | /| / / ___/\n' +
      ' / / / /_/ / / /  /  __/ |/ / /  __/ |/ |/ (__  )\n' +
      '/_/_/_.___(_)_/   \\___/|___/_/\\___/|__/|__/____/\n' +
      'Happy hacking! https://github.com/permacommons/lib.reviews\n\n'
  );

  initialized = true;
  return libreviews;
}

const libreviews: LibreviewsAPI = {
  msg,
  resolveString,
  getLanguageIDSpan,
  trimInput,
  setupPasswordReveal,
  enableRequiredGroup,
  disableRequiredGroup,
  repaintFocusedHelp,
  addHelpListeners,
  updateContentClickHandlers,
  validateURL,
  urlHasSupportedProtocol,
  activeRTEs: {},
};

// Auto-initialize and expose globally when loaded in browser
if (typeof window !== 'undefined') {
  const api = initializeLibreviews();
  if (!window.libreviews) window.libreviews = api;
}

export { initializeLibreviews };

export default libreviews;
