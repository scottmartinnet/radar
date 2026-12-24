# radar

Weather radar you can fly through. It reads NOAA's raw NEXRAD scans in the browser, builds
the storms in 3D and lets you look at them from 100,000 ft down to the ground. There is no server.

The demo is a storm near Columbus, Ohio, on 17 August 2024, which can also be laid over a photo
taken at the same moment.

## Run it

    npm install
    tools/get-demo.sh   # the demo's radar scans, about 20 MB
    npm run dev

`npm test` runs the tests.

## Credits

Radar: NOAA NEXRAD. Photo: [EF5, Wikimedia Commons, CC0](https://commons.wikimedia.org/wiki/File:Cumulonimbus_cloud_in_Columbus,_OH.jpg).
Decoder: [nexrad-level-2-data](https://github.com/netbymatt/nexrad-level-2-data).
