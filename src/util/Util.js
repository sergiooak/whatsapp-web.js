'use strict';

const path = require('path');
const Crypto = require('crypto');
const { tmpdir } = require('os');
const ffmpeg = require('fluent-ffmpeg');
const webp = require('node-webpmux');
const fs = require('fs').promises;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Utility methods
 */
class Util {
    constructor() {
        throw new Error(
            `The ${this.constructor.name} class may not be instantiated.`,
        );
    }

    static generateHash(length) {
        var result = '';
        var characters =
            'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        var charactersLength = characters.length;
        for (var i = 0; i < length; i++) {
            result += characters.charAt(
                Math.floor(Math.random() * charactersLength),
            );
        }
        return result;
    }

    /**
     * Sets default properties on an object that aren't already specified.
     * @param {Object} def Default properties
     * @param {Object} given Object to assign defaults to
     * @returns {Object}
     * @private
     */
    static mergeDefault(def, given) {
        if (!given) return def;
        for (const key in def) {
            if (!has(given, key) || given[key] === undefined) {
                given[key] = def[key];
            } else if (given[key] === Object(given[key])) {
                given[key] = Util.mergeDefault(def[key], given[key]);
            }
        }

        return given;
    }

    /**
     * Formats a image to webp
     * @param {MessageMedia} media
     *
     * @returns {Promise<MessageMedia>} media in webp format
     */
    static async formatImageToWebpSticker(media, pupPage) {
        if (!media.mimetype.includes('image'))
            throw new Error('media is not a image');

        if (media.mimetype.includes('webp')) {
            return media;
        }

        return pupPage.evaluate((media) => {
            return window.WWebJS.toStickerData(media);
        }, media);
    }

    /**
     * Formats a video to webp
     * @param {MessageMedia} media
     *
     * @returns {Promise<MessageMedia>} media in webp format
     */
    static async formatVideoToWebpSticker(media) {
        if (!media.mimetype.includes('video'))
            throw new Error('media is not a video');

        const videoType = media.mimetype.split('/')[1];

        const tempFile = path.join(
            tmpdir(),
            `${Crypto.randomBytes(6).readUIntLE(0, 6).toString(36)}.webp`,
        );

        const stream = new (require('stream').Readable)();
        const buffer = Buffer.from(
            media.data.replace(`data:${media.mimetype};base64,`, ''),
            'base64',
        );
        stream.push(buffer);
        stream.push(null);

        await new Promise((resolve, reject) => {
            ffmpeg(stream)
                .inputFormat(videoType)
                .on('error', reject)
                .on('end', () => resolve(true))
                .addOutputOptions([
                    '-vcodec',
                    'libwebp',
                    '-vf',
                    // eslint-disable-next-line no-useless-escape
                    "scale='iw*min(300/iw\,300/ih)':'ih*min(300/iw\,300/ih)',format=rgba,pad=300:300:'(300-iw)/2':'(300-ih)/2':'#00000000',setsar=1,fps=10",
                    '-loop',
                    '0',
                    '-ss',
                    '00:00:00.0',
                    '-t',
                    '00:00:05.0',
                    '-preset',
                    'default',
                    '-an',
                    '-vsync',
                    '0',
                    '-s',
                    '512:512',
                ])
                .toFormat('webp')
                .save(tempFile);
        });

        const data = await fs.readFile(tempFile, 'base64');
        await fs.unlink(tempFile);

        return {
            mimetype: 'image/webp',
            data: data,
            filename: media.filename,
        };
    }

    /**
     * Sticker metadata.
     * @typedef {Object} StickerMetadata
     * @property {string} [name]
     * @property {string} [author]
     * @property {string[]} [categories]
     */

    /**
     * Formats a media to webp
     * @param {MessageMedia} media
     * @param {StickerMetadata} metadata
     *
     * @returns {Promise<MessageMedia>} media in webp format
     */
    static async formatToWebpSticker(media, metadata, pupPage) {
        let webpMedia;

        if (media.mimetype.includes('image'))
            webpMedia = await this.formatImageToWebpSticker(media, pupPage);
        else if (media.mimetype.includes('video'))
            webpMedia = await this.formatVideoToWebpSticker(media);
        else throw new Error('Invalid media format');

        if (metadata.name || metadata.author) {
            const img = new webp.Image();
            const hash = this.generateHash(32);
            const stickerPackId = hash;
            const packname = metadata.name;
            const author = metadata.author;
            const categories = metadata.categories || [''];
            const json = {
                'sticker-pack-id': stickerPackId,
                'sticker-pack-name': packname,
                'sticker-pack-publisher': author,
                emojis: categories,
            };
            let exifAttr = Buffer.from([
                0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00,
                0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00,
                0x00, 0x00,
            ]);
            let jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
            let exif = Buffer.concat([exifAttr, jsonBuffer]);
            exif.writeUIntLE(jsonBuffer.length, 14, 4);
            await img.load(Buffer.from(webpMedia.data, 'base64'));
            img.exif = exif;
            webpMedia.data = (await img.save(null)).toString('base64');
        }

        return webpMedia;
    }

    /**
     * Sticker audio options.
     * @typedef {Object} StickerAudioOptions
     * @property {number} [maxDuration=10] - Audio is cut at this many seconds
     * @property {number} [maxBytes=1048576] - Max size of the encoded audio
     */

    /**
     * Converts any audio (or video with an audio track) to the format WhatsApp
     * accepts for sound stickers: mono OGG Opus, cut at `maxDuration`.
     * @param {MessageMedia} media
     * @param {StickerAudioOptions} [options]
     * @returns {Promise<{mimetype: string, data: string, duration: number, size: number}>}
     */
    static async formatToStickerAudio(media, options = {}) {
        const maxDuration = options.maxDuration || 10;
        const maxBytes = options.maxBytes || 1024 * 1024;
        if (
            !media.mimetype.includes('audio') &&
            !media.mimetype.includes('video')
        )
            throw new Error('Sticker audio must be an audio or video media');

        const base = path.join(
            tmpdir(),
            Crypto.randomBytes(6).readUIntLE(0, 6).toString(36),
        );
        const input = `${base}.in`;
        const output = `${base}.ogg`;
        await fs.writeFile(
            input,
            Buffer.from(
                media.data.replace(`data:${media.mimetype};base64,`, ''),
                'base64',
            ),
        );

        const encode = (bitrate) =>
            new Promise((resolve, reject) => {
                ffmpeg(input)
                    .on('error', reject)
                    .on('end', () => resolve(true))
                    .addOutputOptions([
                        '-vn',
                        '-ac',
                        '1',
                        '-ar',
                        '48000',
                        '-c:a',
                        'libopus',
                        '-b:a',
                        `${bitrate}k`,
                        '-t',
                        String(maxDuration),
                        '-map_metadata',
                        '-1',
                    ])
                    .toFormat('ogg')
                    .save(output);
            });

        try {
            let data;
            for (const bitrate of [64, 32, 16]) {
                await encode(bitrate);
                data = await fs.readFile(output);
                if (data.length <= maxBytes) break;
            }
            if (data.length > maxBytes)
                throw new Error('Sticker audio is too large');

            return {
                mimetype: 'audio/ogg; codecs=opus',
                data: data.toString('base64'),
                duration: Util.getOggOpusDuration(data),
                size: data.length,
            };
        } finally {
            await fs.unlink(input).catch(() => {});
            await fs.unlink(output).catch(() => {});
        }
    }

    /**
     * Reads the duration of an OGG Opus file from its last page granule.
     * @param {Buffer} buffer
     * @returns {number} duration in whole seconds (at least 1)
     */
    static getOggOpusDuration(buffer) {
        const head = buffer.indexOf('OpusHead');
        const preSkip = head >= 0 ? buffer.readUInt16LE(head + 10) : 0;
        const last = buffer.lastIndexOf('OggS');
        if (last < 0) return 1;
        const granule = Number(buffer.readBigUInt64LE(last + 6));
        return Math.max(1, Math.round((granule - preSkip) / 48000));
    }

    /**
     * Configure ffmpeg path
     * @param {string} path
     */
    static setFfmpegPath(path) {
        ffmpeg.setFfmpegPath(path);
    }
}

module.exports = Util;
