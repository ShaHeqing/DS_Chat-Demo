(function () {
    'use strict';

    // Once the React UI has mounted its input area, tell the shell so it can
    // call reportFullyDrawn(). Polling on animation frames is cheaper than a
    // document-wide MutationObserver while React is building the page.
    var reported = false;
    function check() {
        if (reported || !document.querySelector('textarea')) {
            if (!reported) {
                requestAnimationFrame(check);
            }
            return;
        }
        reported = true;
        requestAnimationFrame(function () {
            console.log('__chatdemo_ready__');
        });
    }
    check();
})();
