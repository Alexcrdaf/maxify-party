// gh-pages already carries this small PeerJS 1.5.5 compatibility fix in its minified
// bundle. Apply it to the pinned module as Vite reads it, not to node_modules or dist.
// Fail visibly on dependency upgrades rather than silently shipping a broken queue.
import type { Plugin } from 'vite';
export function peerIceQueue(): Plugin {
  return {
    name: 'maxify-peerjs-early-ice',
    enforce: 'pre',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').endsWith('/peerjs/dist/bundler.mjs')) return null;
      function replace(before: string, after: string) {
        if (source.split(before).length !== 2)
          throw new Error('Review early ICE handling after the PeerJS update');
        source = source.replace(before, after);
      }
      replace(
        'constructor(connection){\n        this.connection = connection;',
        'constructor(connection){\n        this.pendingIce = [];\n        this.connection = connection;'
      );
      replace(
        'await peerConnection.setRemoteDescription(sdp);',
        'await peerConnection.setRemoteDescription(sdp);\n            for (const candidate of this.pendingIce.splice(0)) await this.handleCandidate(candidate);'
      );
      replace(
        'await this.connection.peerConnection.addIceCandidate(ice);',
        `const pc = this.connection.peerConnection;
            if (!pc || pc.signalingState === 'closed') return;
            if (!pc.remoteDescription) { this.pendingIce.push(ice); return; }
            await pc.addIceCandidate(ice);`
      );
      // Some RTC adapters report the same incoming channel twice. PeerJS
      // attaches an anonymous message listener each time (also corrupts chunks).
      replace(
        'connection._initializeDataChannel(dataChannel);',
        'if (connection && connection.dataChannel !== dataChannel) connection._initializeDataChannel(dataChannel);'
      );
      return { code: source, map: null };
    },
  };
}
