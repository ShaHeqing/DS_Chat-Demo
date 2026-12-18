/*
 * DeepSeek-style collapsing for the thinking / tool-step timeline.
 *
 * While the model is thinking, the bundle mounts the whole timeline. The
 * official Android app only peeks at the last few lines during generation and
 * collapses to the title once thinking ends. This script reproduces that:
 *
 * - active: timeline is clipped to about five lines, pinned to the tail, with
 *   a bottom fade; tapping the title unfolds the full timeline and tapping
 *   again returns to the preview;
 * - done: the timeline collapses to a single title row (animated when motion
 *   is allowed), and a history area that was never seen in progress starts
 *   collapsed without an animation;
 * - manual expansion wins for the rest of this page session, including when a
 *   chat is left and reopened. Reloading the page resets that choice, matching
 *   the official Android app.
 *
 * The bundle's title handler lives on the clickable row. Synthetic clicks are
 * dispatched one tick after the current event: the HTML spec's per-element
 * "click in progress" flag makes element.click() a no-op while that same
 * element is still dispatching the original click.
 */
(function () {
    'use strict';

    if (window.__chatDemoThinkingAutoCollapseInstalled) {
        return;
    }
    window.__chatDemoThinkingAutoCollapseInstalled = true;

    // Only the timeline row inside a ReplyArea count: the sidebar session
    // header and dialog headers reuse other "title-<hash>" classes.
    var TITLE_SELECTOR =
        'div[class^="area-"] > div[class*="title-"], ' +
        'div[class*=" area-"] > div[class*="title-"]';
    var ANIMATION_MS = 300;
    var FADE_MS = 170;
    var EASE = 'cubic-bezier(0.2, 0, 0, 1)';
    var PREVIEW_LINES = 5.2;
    var PREVIEW_FADE =
        'linear-gradient(to bottom, #000 0%, #000 68%, rgba(0, 0, 0, 0) 100%)';

    // These maps deliberately live in memory only. The official app remembers
    // a manual expansion while switching chats, but not after a cold restart.
    var messageStates = new Map();
    var activeTitles = new WeakSet();
    var animations = new WeakMap();
    var bypassClicks = new WeakSet();
    var pendingExpansions = new WeakSet();
    var scanScheduled = false;
    var reducedMotion = window.matchMedia
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    function normalizedText(element, limit) {
        var text = element.textContent || '';
        if (limit && text.length > limit) {
            text = text.slice(0, limit);
        }
        return text.replace(/\s+/g, ' ').trim();
    }

    function titleKind(title) {
        var text = normalizedText(title);
        if (/^已思考（用时 \d+ 秒）$/.test(text) ||
                /^Thought for \d+ seconds?$/.test(text) ||
                text === '深度思考' || text === 'DeepThink' ||
                text === '已停止' || text === 'Stopped') {
            return 'done';
        }
        if (text === '正在思考' || text === '正在搜索' ||
                text === '正在浏览网页' || text === '正在阅读' ||
                text === '搜索中...' || text === '图像搜索中...' ||
                text === 'Thinking' || text === 'Searching' ||
                text === 'Searching the web' || text === 'Browsing the web' ||
                text === 'Browsing' || text === 'Reading' ||
                text === 'Searching...' || text === 'Searching by image...') {
            return 'active';
        }
        return null;
    }

    function getSteps(title) {
        return title.nextElementSibling;
    }

    function previewLineHeight(steps) {
        var probe = steps.querySelector('.ds-think-content .ds-markdown') ||
            steps.querySelector('.ds-think-content');
        if (probe) {
            var computed = window.getComputedStyle(probe);
            var line = parseFloat(computed.lineHeight);
            if (isFinite(line) && line >= 8) {
                return line;
            }
            var size = parseFloat(computed.fontSize);
            if (isFinite(size) && size >= 8) {
                return size * 1.7;
            }
        }
        return 24;
    }

    // The official app peeks at the tail of the timeline while thinking. Clip
    // the steps container to a few lines and keep it pinned to the bottom.
    function applyPreview(title) {
        var steps = getSteps(title);
        if (!steps || steps.__chatDemoPreview) {
            return;
        }
        steps.__chatDemoPreviewCss = steps.style.cssText;
        steps.__chatDemoPreview = true;
        steps.style.overflow = 'hidden';
        steps.style.overflowAnchor = 'none';
        steps.style.maxHeight =
            Math.round(previewLineHeight(steps) * PREVIEW_LINES) + 'px';
        steps.style.webkitMaskImage = PREVIEW_FADE;
        steps.style.maskImage = PREVIEW_FADE;
        followPreview(steps);
        startPreviewLoop();
    }

    function clearPreview(title) {
        var steps = getSteps(title);
        if (!steps || !steps.__chatDemoPreview) {
            return;
        }
        steps.__chatDemoPreview = false;
        steps.style.cssText = steps.__chatDemoPreviewCss || '';
        steps.__chatDemoPreviewCss = '';
        steps.scrollTop = 0;
    }

    function followPreview(steps) {
        steps.scrollTop = steps.scrollHeight;
    }

    var previewLoopRunning = false;

    function startPreviewLoop() {
        if (previewLoopRunning) {
            return;
        }
        previewLoopRunning = true;
        requestAnimationFrame(function tick() {
            var titles = document.querySelectorAll(TITLE_SELECTOR);
            var any = false;
            for (var i = 0; i < titles.length; i++) {
                var steps = getSteps(titles[i]);
                if (steps && steps.__chatDemoPreview) {
                    followPreview(steps);
                    any = true;
                }
            }
            if (any) {
                requestAnimationFrame(tick);
            } else {
                previewLoopRunning = false;
            }
        });
    }

    // Apply the preview synchronously from the observer callback: microtasks
    // run before paint, so a freshly mounted timeline never flashes open.
    function applyActivePreviews() {
        var titles = document.querySelectorAll(TITLE_SELECTOR);
        for (var i = 0; i < titles.length; i++) {
            var title = titles[i];
            if (titleKind(title) === 'active' && !title.__chatDemoPreviewExpanded) {
                applyPreview(title);
            }
        }
    }

    function messageKey(title) {
        // Without the mounted steps there is no stable identity: the answer
        // below is still streaming and the thinking text is unavailable. The
        // element-level flag covers this state; persistence resumes once the
        // steps are mounted.
        var steps = getSteps(title);
        if (!steps) {
            return null;
        }
        var thinking = normalizedText(steps, 420).slice(0, 320);
        if (!thinking) {
            var area = title.parentElement;
            var message = area ? area.parentElement : null;
            var answerNode = message
                ? message.querySelector('.ds-assistant-message-main-content')
                : null;
            var answer = answerNode ? normalizedText(answerNode, 220).slice(0, 160) : '';
            thinking = answer ? 'a:' + answer : 's:';
        }
        return normalizedText(title, 80) + '|' + thinking;
    }

    function isUserExpanded(title) {
        // Element state wins: keys change while the answer streams, but the
        // user's choice for this mounted area must not.
        if (title.__chatDemoUserExpanded) {
            return true;
        }
        var key = messageKey(title);
        var state = key ? messageStates.get(key) : null;
        if (state && state.userExpanded) {
            title.__chatDemoUserExpanded = true;
            title.__chatDemoPersistedKey = key;
            return true;
        }
        return false;
    }

    function persistUserExpanded(title) {
        if (!title.__chatDemoUserExpanded) {
            return;
        }
        var key = messageKey(title);
        if (!key || key === title.__chatDemoPersistedKey) {
            return;
        }
        // Drop the previous representation of this same area so a streaming
        // answer cannot leave a stale expanded=true key behind.
        if (title.__chatDemoPersistedKey) {
            messageStates.delete(title.__chatDemoPersistedKey);
        }
        title.__chatDemoPersistedKey = key;
        var state = messageStates.get(key) || {};
        state.userExpanded = true;
        messageStates.set(key, state);
    }

    function setUserExpanded(title, expanded) {
        title.__chatDemoUserExpanded = expanded;
        var key = messageKey(title);
        if (!key) {
            // No stable key while the steps are unmounted. Forget the previous
            // bookkeeping so the new choice is written once they mount again.
            if (title.__chatDemoPersistedKey) {
                messageStates.delete(title.__chatDemoPersistedKey);
                title.__chatDemoPersistedKey = null;
            }
            return;
        }
        if (title.__chatDemoPersistedKey && title.__chatDemoPersistedKey !== key) {
            messageStates.delete(title.__chatDemoPersistedKey);
        }
        title.__chatDemoPersistedKey = key;
        var state = messageStates.get(key) || {};
        state.userExpanded = expanded;
        messageStates.set(key, state);
    }

    function reactToggle(title) {
        bypassClicks.add(title);
        title.click();
        bypassClicks.delete(title);
    }

    // Same-element clicks are ignored by the browser while the event that
    // triggered this handler is still being dispatched, so wait one tick.
    function deferReactToggle(title) {
        setTimeout(function () {
            reactToggle(title);
        }, 0);
    }

    function cancelAnimation(title) {
        var animation = animations.get(title);
        if (!animation) {
            return;
        }
        clearTimeout(animation.timer);
        animation.steps.style.cssText = animation.originalCss;
        animations.delete(title);
    }

    function animateCollapse(title, steps) {
        cancelAnimation(title);
        var height = steps.getBoundingClientRect().height;
        if (height < 1) {
            deferReactToggle(title);
            return;
        }
        var originalCss = steps.style.cssText;
        steps.style.boxSizing = 'border-box';
        steps.style.height = height + 'px';
        steps.style.maxHeight = height + 'px';
        steps.style.overflow = 'hidden';
        steps.style.opacity = '1';
        steps.style.willChange = 'height, opacity';
        steps.getBoundingClientRect();
        steps.style.transition =
            'height ' + ANIMATION_MS + 'ms ' + EASE + ', ' +
            'max-height ' + ANIMATION_MS + 'ms ' + EASE + ', ' +
            'opacity ' + FADE_MS + 'ms ease-out';
        steps.style.height = '0px';
        steps.style.maxHeight = '0px';
        steps.style.opacity = '0';

        var animation = {
            direction: 'collapse',
            steps: steps,
            originalCss: originalCss,
            timer: 0
        };
        animation.timer = setTimeout(function () {
            animations.delete(title);
            reactToggle(title);
            steps.style.cssText = originalCss;
        }, ANIMATION_MS + 30);
        animations.set(title, animation);
    }

    function animateExpansion(title) {
        if (pendingExpansions.has(title)) {
            return;
        }
        pendingExpansions.add(title);
        var attempts = 0;
        setTimeout(function () {
            reactToggle(title);
            requestAnimationFrame(start);
        }, 0);

        function start() {
            // React commits this discrete update on its own schedule; wait a
            // few frames for the steps container before measuring it.
            var steps = getSteps(title);
            if (!steps) {
                if (++attempts < 4) {
                    requestAnimationFrame(start);
                } else {
                    pendingExpansions.delete(title);
                }
                return;
            }
            pendingExpansions.delete(title);
            if (!motionAllowed()) {
                return;
            }
            cancelAnimation(title);
            var height = steps.getBoundingClientRect().height;
            if (height < 1) {
                return;
            }
            var originalCss = steps.style.cssText;
            steps.style.boxSizing = 'border-box';
            steps.style.height = '0px';
            steps.style.maxHeight = '0px';
            steps.style.overflow = 'hidden';
            steps.style.opacity = '0';
            steps.style.willChange = 'height, opacity';
            steps.getBoundingClientRect();
            steps.style.transition =
                'height ' + ANIMATION_MS + 'ms ' + EASE + ', ' +
                'max-height ' + ANIMATION_MS + 'ms ' + EASE + ', ' +
                'opacity ' + FADE_MS + 'ms ease-in';
            steps.style.height = height + 'px';
            steps.style.maxHeight = height + 'px';
            steps.style.opacity = '1';

            var animation = {
                direction: 'expand',
                steps: steps,
                originalCss: originalCss,
                timer: 0
            };
            animation.timer = setTimeout(function () {
                steps.style.cssText = originalCss;
                animations.delete(title);
            }, ANIMATION_MS + 30);
            animations.set(title, animation);
        }
    }

    function motionAllowed() {
        return !(reducedMotion && reducedMotion.matches);
    }

    function collapse(title, animate) {
        var steps = getSteps(title);
        if (!steps) {
            title.__chatDemoThinkingCollapsed = true;
            return;
        }
        title.__chatDemoThinkingCollapsed = true;
        if (animate && motionAllowed()) {
            animateCollapse(title, steps);
        } else if (animate) {
            deferReactToggle(title);
        } else {
            reactToggle(title);
        }
    }

    function scan() {
        var titles = document.querySelectorAll(TITLE_SELECTOR);
        for (var i = 0; i < titles.length; i++) {
            var title = titles[i];
            var kind = titleKind(title);
            if (!kind) {
                continue;
            }
            if (kind === 'active') {
                activeTitles.add(title);
                if (!title.__chatDemoPreviewExpanded) {
                    applyPreview(title);
                }
                continue;
            }

            // Thinking ended: the preview (or a temporary unfold) goes away.
            title.__chatDemoPreviewExpanded = false;

            // A user-expanded message stays open when its DOM is recreated by
            // chat navigation. All other completed histories start collapsed.
            if (isUserExpanded(title)) {
                persistUserExpanded(title);
                continue;
            }
            if (title.__chatDemoThinkingCollapsed && !getSteps(title)) {
                continue;
            }
            if (animations.has(title)) {
                continue;
            }
            collapse(title, activeTitles.has(title));
        }
    }

    function scheduleScan() {
        if (scanScheduled) {
            return;
        }
        scanScheduled = true;
        requestAnimationFrame(function () {
            scanScheduled = false;
            scan();
        });
    }

    function closestTitle(target) {
        var node = target;
        while (node && node !== document) {
            if (node.nodeType === 1 && node.matches(TITLE_SELECTOR) && titleKind(node)) {
                return node;
            }
            node = node.parentElement;
        }
        return null;
    }

    document.addEventListener('click', function (event) {
        var title = closestTitle(event.target);
        if (!title || bypassClicks.has(title)) {
            return;
        }

        // React owns the collapsed state. Intercept the real click, play the
        // motion, then use a marked synthetic click to update that state.
        event.preventDefault();
        event.stopPropagation();
        if (event.stopImmediatePropagation) {
            event.stopImmediatePropagation();
        }

        var kind = titleKind(title);
        var animation = animations.get(title);
        if (animation) {
            cancelAnimation(title);
            if (animation.direction === 'collapse') {
                // The React area is still open while a collapse is animating.
                // Keep it open and treat the tap as an explicit expansion.
                if (kind === 'done') {
                    setUserExpanded(title, true);
                }
                title.__chatDemoThinkingCollapsed = false;
                clearPreview(title);
                return;
            }
        }

        if (kind === 'active') {
            // The official app shows a tail preview while thinking: tap to
            // unfold the whole timeline, tap again to fold back to the tail.
            var activeSteps = getSteps(title);
            if (!activeSteps) {
                return;
            }
            if (activeSteps.__chatDemoPreview) {
                clearPreview(title);
                title.__chatDemoPreviewExpanded = true;
                title.scrollIntoView({ block: 'nearest', behavior: 'instant' });
            } else {
                applyPreview(title);
                title.__chatDemoPreviewExpanded = false;
            }
            return;
        }

        if (getSteps(title)) {
            if (kind === 'done') {
                setUserExpanded(title, false);
            }
            collapse(title, true);
        } else {
            if (kind === 'done') {
                setUserExpanded(title, true);
            }
            title.__chatDemoThinkingCollapsed = false;
            animateExpansion(title);
        }
    }, true);

    var observer = new MutationObserver(function () {
        applyActivePreviews();
        scheduleScan();
    });

    // The script may be injected at document start, before <html> exists.
    function start() {
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            characterData: true
        });
        scan();
    }
    if (document.documentElement) {
        start();
    } else {
        document.addEventListener('DOMContentLoaded', start, {once: true});
    }
})();
