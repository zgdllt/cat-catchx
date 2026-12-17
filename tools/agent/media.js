'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fail } = require('./capture.js');

// Only open stand-alone local media, not playlists that could trigger more I/O.
const formats = ['-protocol_whitelist', 'file', '-format_whitelist',
    'mov,matroska,webm,mpegts,mpeg,avi,flv,ogg,asf,flac,mp3,aac,wav'];

function run(cmd, args, message) {
    const result = spawnSync(cmd, ['-v', 'error', ...args], { encoding: 'utf8' });
    if (result.error?.code === 'ENOENT') { fail('DEPENDENCY', `${cmd} not found on PATH.`); }
    if (result.status !== 0) { fail('MEDIA', message); }
    return result.stdout;
}

function probe(file) {
    const { streams, format } = JSON.parse(run('ffprobe', [...formats, '-show_entries',
        'format=duration,format_name:stream=codec_type,codec_name,width,height,duration:stream_disposition=attached_pic',
        '-of', 'json', file], 'Not a readable video container.'));
    const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const seconds = Number(video?.duration || format.duration);
    if (!video || !Number.isFinite(seconds) || seconds <= 0) { fail('MEDIA', 'No finite video track. A single fragment is not a recording.'); }
    const audio = streams.find(s => s.codec_type === 'audio');
    return {
        bytes: fs.statSync(file).size, seconds, width: video.width, height: video.height,
        codec: video.codec_name, audio: audio?.codec_name || null, container: format.format_name.split(',')[0]
    };
}

function finishDownload(dir, separateAudio) {
    const source = path.join(dir, 'source.bin');
    const audio = path.join(dir, 'audio.bin');
    const input = separateAudio ? path.join(dir, 'combined.mkv') : source;
    if (separateAudio) {
        run('ffmpeg', ['-nostdin', '-n', ...formats, '-i', source, ...formats, '-i', audio,
            '-map', '0:V:0', '-map', '1:a:0', '-c', 'copy', input], 'Could not merge the selected video and audio.');
    }
    const media = probe(input);
    run('ffmpeg', ['-nostdin', '-xerror', ...formats, '-i', input, '-map', '0:V:0', '-map', '0:a:0?', '-t', '0.3', '-f', 'null', '-'],
        'The beginning of the recording could not be decoded.');
    const ext = { mov: 'mp4', matroska: 'mkv', mpegts: 'ts', mpeg: 'mpg', ogg: 'ogv' }[media.container] || media.container;
    const file = path.join(dir, `video.${ext}`);
    fs.renameSync(input, file);
    if (separateAudio) {
        fs.unlinkSync(source);
        fs.unlinkSync(audio);
    }
    return { file, media };
}

module.exports = { finishDownload };
