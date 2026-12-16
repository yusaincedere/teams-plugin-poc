// Forwards mono microphone frames to the page. Runs inside an AudioWorklet.
class PcmForwarder extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('pcm-forwarder', PcmForwarder);
