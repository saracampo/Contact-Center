import * as mediasoupClient
from 'mediasoup-client';

import { io }
from 'socket.io-client';

const socket =
  io('http://192.168.56.10:3000');

const startBtn =
  document.getElementById('startBtn');

startBtn.onclick = async () => {

  console.log('🚀 iniciando broadcaster');

  const audioContext =
    new AudioContext();

  const response =
    await fetch('/sample.mp3');

  const arrayBuffer =
    await response.arrayBuffer();

  const audioBuffer =
    await audioContext.decodeAudioData(
      arrayBuffer
    );

  console.log('✅ mp3 decodificado');

  const destination =
    audioContext.createMediaStreamDestination();

  const source =
    audioContext.createBufferSource();

  source.buffer = audioBuffer;

  source.loop = true;

  source.connect(destination);

  source.start();

  console.log('✅ audio iniciado');

  const track =
    destination.stream.getAudioTracks()[0];

  console.log('✅ track obtenida');

  const rtpCapabilities =
    await new Promise(resolve => {

      socket.emit(

        'getRtpCapabilities',

        data => resolve(data)
      );
    });

  const device =
    new mediasoupClient.Device();

  await device.load({

    routerRtpCapabilities:
      rtpCapabilities
  });

  console.log('✅ device cargado');

  const transportData =
    await new Promise(resolve => {

      socket.emit(

        'createProducerTransport',

        data => resolve(data)
      );
    });

  const transport =
    device.createSendTransport(
      transportData
    );

  transport.on(

    'connect',

    async (

      { dtlsParameters },

      callback,
      errback
    ) => {

      socket.emit(

        'connectProducerTransport',

        { dtlsParameters },

        (r) => {
          if (r && r.error) return errback(new Error(r.error));
          callback();
        }
      );
    }
  );

  transport.on(

    'produce',

    async (

      { kind, rtpParameters },

      callback,
      errback
    ) => {

      socket.emit(

        'produce',

        {

          kind,

          rtpParameters
        },

        (r) => {
          if (!r || r.error) return errback(new Error(r ? r.error : 'sin respuesta'));
          callback({ id: r.id });
        }
      );
    }
  );

  await transport.produce({

    track
  });

  console.log('🎵 producer creado');
};