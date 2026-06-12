import * as mediasoupClient
from 'mediasoup-client';

import { io }
from 'socket.io-client';

const socket =
  io('http://192.168.56.10:3000');

const startBtn =
  document.getElementById('startBtn');

const remoteAudio =
  document.getElementById('remoteAudio');

startBtn.onclick = async () => {

  console.log('🚀 iniciando listener');

  const rtpCapabilities =
    await new Promise(resolve => {

      socket.emit(

        'getRtpCapabilities',

        data => resolve(data)
      );
    });

  console.log('✅ RTP capabilities');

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

        'createConsumerTransport',

        data => resolve(data)
      );
    });

  const transport =
    device.createRecvTransport(
      transportData
    );

  transport.on(

    'connect',

    async (

      { dtlsParameters },

      callback
    ) => {

      console.log(
        'consumer connect'
      );

      socket.emit(

        'connectConsumerTransport',

        { dtlsParameters },

        callback
      );
    }
  );

  transport.on(

    'connectionstatechange',

    state => {

      console.log(
        'consumer state:',
        state
      );
    }
  );

  const consumerData =
    await new Promise(resolve => {

      socket.emit(

        'consume',

        {

          rtpCapabilities:
            device.rtpCapabilities
        },

        data => resolve(data)
      );
    });

  console.log(
    '✅ consumer data recibida'
  );

  const consumer =
    await transport.consume({

      id: consumerData.id,

      producerId:
        consumerData.producerId,

      kind:
        consumerData.kind,

      rtpParameters:
        consumerData.rtpParameters
    });

  console.log('🔊 consumer creado');

  const stream =
    new MediaStream();

  stream.addTrack(consumer.track);

  remoteAudio.srcObject =
    stream;

  remoteAudio.play().catch(function () {
    document.addEventListener('click', function retry() {
      remoteAudio.play().catch(function () {});
      document.removeEventListener('click', retry);
    }, { once: true });
  });

  console.log(
    '🔊 remote playing'
  );

  await new Promise(resolve => {

    socket.emit(

      'resume',

      resolve
    );
  });

  console.log(
    '✅ consumer resumed'
  );

  console.log(
    '🔥 LOOPBACK FUNCIONANDO'
  );
};