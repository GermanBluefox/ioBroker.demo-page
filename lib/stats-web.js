'use strict';
/**
 * Web extension of demo-page: counts the calls of the public page for the statistics in the admin.
 *
 * The page sends a small beacon to `/demo-page/stats` when it is opened, when a live view is shown and when
 * a file is downloaded. Here the events are checked and summed up for a few seconds, then the sums go to
 * the demo-page instance, which keeps the statistics.
 *
 * Privacy: no cookie, nothing in the browser. For the number of visitors per day the IP address and the
 * browser are hashed together with a random key of the day. The key and the hashes live only in memory
 * and are dropped at midnight, so a visitor of yesterday can not be recognized today. No address is stored.
 */
const crypto = require('node:crypto');

/** Below the path of the adapter, as web wants it for a public path, and so also without login of web */
const ROUTE = '/demo-page/stats';
const EVENTS = ['open', 'view', 'download'];
const ID = /^[A-Za-z0-9._-]{1,120}$/;
/** Machines are no visitors: search engines, link previews, monitoring and test browsers */
const ROBOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|curl|wget|python|java\/|httpclient|okhttp|monitor|uptime|go-http|axios|node-fetch|phantom|puppeteer|playwright/i;
const FLUSH_MS = 15000;
/** One visitor can not fill the statistics with a script */
const MAX_EVENTS_PER_VISITOR = 300;
const MAX_BODY = 1024;

class DemoPageStats {
    /**
     * @param {import('http').Server} server
     * @param {Record<string, any>} webSettings
     * @param {any} adapter the adapter of web
     * @param {any} instanceSettings the instance object of demo-page
     * @param {any} app the Express app for this extension
     */
    constructor(server, webSettings, adapter, instanceSettings, app) {
        this.adapter = adapter;
        this.target = (instanceSettings?._id || 'system.adapter.demo-page.0').replace(/^system\.adapter\./, '');
        this.timeZone = undefined;
        this.day = '';
        this.salt = null;
        /** @type {Map<string, number>} hash of a visitor, events of today */
        this.visitors = new Map();
        this.pending = null;
        this.timer = null;

        adapter
            .getForeignObjectAsync('system.config')
            .then(obj => {
                const zone = obj?.common?.timezone;
                if (zone) {
                    new Intl.DateTimeFormat('en', { timeZone: zone });
                    this.timeZone = zone;
                }
            })
            .catch(() => {});

        adapter.log.info(`demo-page statistics: counting calls of ${ROUTE} for ${this.target}`);
    }

    /**
     * The beacon comes without login, so the path is public also on a web instance with authentication.
     * web hands it over in front of its body parsers and the session.
     */
    publicRoutes() {
        return [
            {
                path: ROUTE,
                handler: (req, res) => {
                    if (req.method === 'POST') {
                        this.receive(req, res);
                    } else {
                        // a GET shows in the browser that the extension runs
                        res.status(204).end();
                    }
                },
            },
        ];
    }

    /** Today as YYYY-MM-DD in the time zone of the system */
    today() {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: this.timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).formatToParts(new Date());
        const get = type => parts.find(part => part.type === type)?.value;
        return `${get('year')}-${get('month')}-${get('day')}`;
    }

    receive(req, res) {
        const agent = String(req.headers['user-agent'] || '');
        if (!agent || ROBOT.test(agent) || req.headers['x-purpose'] === 'preview' || req.headers.purpose === 'prefetch') {
            res.status(204).end();
            return;
        }
        readBody(req)
            .finally(() => res.status(204).end())
            .then(text => {
                let event;
                try {
                    event = JSON.parse(text);
                } catch {
                    return;
                }
                if (!event || !EVENTS.includes(event.e) || (event.e !== 'open' && !ID.test(String(event.id || '')))) {
                    return;
                }
                this.count(event.e, event.id, clientAddress(req), agent);
            })
            .catch(() => {});
    }

    count(type, id, address, agent) {
        const day = this.today();
        if (day !== this.day) {
            // a new day: new key, the hashes of yesterday are gone
            this.day = day;
            this.salt = crypto.randomBytes(32);
            this.visitors.clear();
        }
        const visitor = crypto.createHmac('sha256', this.salt).update(`${address}\n${agent}`).digest('base64url');
        const seen = this.visitors.get(visitor) || 0;
        if (seen >= MAX_EVENTS_PER_VISITOR) {
            return;
        }
        this.visitors.set(visitor, seen + 1);

        this.pending = this.pending || {};
        const sums = (this.pending[day] = this.pending[day] || { open: 0, visitors: 0, views: {}, downloads: {} });
        if (!seen) {
            sums.visitors++;
        }
        if (type === 'open') {
            sums.open++;
        } else {
            const list = type === 'view' ? sums.views : sums.downloads;
            list[id] = (list[id] || 0) + 1;
        }
        if (!this.timer) {
            this.timer = setTimeout(() => this.flush(), FLUSH_MS);
        }
    }

    flush() {
        this.timer = null;
        if (!this.pending) {
            return;
        }
        const days = this.pending;
        this.pending = null;
        try {
            this.adapter.sendTo(this.target, 'statsHits', { days });
        } catch (error) {
            this.adapter.log.warn(`demo-page statistics: cannot send the counts: ${error}`);
        }
    }

    unload() {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.flush();
        return Promise.resolve();
    }
}

/**
 * The address of the browser. Behind a reverse proxy it is the last one in X-Forwarded-For: that one the
 * proxy added itself, the ones before come from the browser and could be anything.
 */
function clientAddress(req) {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
        .split(',')
        .map(part => part.trim())
        .filter(Boolean);
    return forwarded[forwarded.length - 1] || req.socket?.remoteAddress || '';
}

/** The body of a beacon: a short text. web may have read it already. */
function readBody(req) {
    if (typeof req.body === 'string') {
        return Promise.resolve(req.body.slice(0, MAX_BODY));
    }
    if (Buffer.isBuffer(req.body)) {
        return Promise.resolve(req.body.subarray(0, MAX_BODY).toString('utf8'));
    }
    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
        return Promise.resolve(JSON.stringify(req.body));
    }
    if (req.readableEnded) {
        return Promise.resolve('');
    }
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY) {
                req.destroy();
                reject(new Error('too large'));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

module.exports = DemoPageStats;
