var fs   = require('fs');


exports.readConfig = function(fileName){
	/* read configuration file block */

	var fileConf = '';
	try {
		fileConf = fs.readFileSync(fileName, { encoding: 'utf8'} );
	}catch(e){
		console.log('Error: failed reading configration file: ' + e.code);
		throw e;
	}

	var lines = fileConf.split(/\r?\n/);
	var config = {};
	for (var i = 0; i < lines.length; i++) {
		var line = lines[i].trim();
		if (!line || line.match(/^#/)) continue;

		var separator = line.indexOf('=');
		if (separator <= 0) {
			throw new Error('Invalid configuration at line ' + (i + 1));
		}

		var key = line.slice(0, separator).trim();
		var value = line.slice(separator + 1).trim();
		if ((value.startsWith("'") && value.endsWith("'")) ||
			(value.startsWith('"') && value.endsWith('"'))) {
			value = value.slice(1, -1);
		}
		config[key] = value;
	}
	return config;
}
