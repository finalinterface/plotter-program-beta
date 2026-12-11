// Executed by the system JavaScript for Automation host with Apple Vision.
ObjC.import('Foundation');
ObjC.import('Vision');
function run(args) {
  const request=$.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel=0;
  const error=Ref();
  const supported=ObjC.deepUnwrap(request.supportedRecognitionLanguagesAndReturnError(error)) || [];
  const languages=['ru-RU','en-US'].filter(k=>supported.includes(k));
  if(languages.length) request.recognitionLanguages=$(languages);
  request.usesLanguageCorrection=true;
  const url=$.NSURL.fileURLWithPath($(args[0]));
  const handler=$.VNImageRequestHandler.alloc.initWithURLOptions(url,$({}));
  if(!handler.performRequestsError($([request]),error)) throw Error('Vision OCR: '+ObjC.unwrap(error[0].localizedDescription));
  const words=[];
  const observations=request.results;
  for(let n=0;n<observations.count;n++) {
    const obs=observations.objectAtIndex(n), candidate=obs.topCandidates(1).firstObject;
    if(!candidate) continue;
    const value=ObjC.unwrap(candidate.string);
    const re=/\S+/g;let part;
    while ((part=re.exec(value))!==null) {
      const match=candidate.boundingBoxForRangeError($.NSMakeRange(part.index,part[0].length),error);
      const b=match ? match.boundingBox : obs.boundingBox;
      words.push({text:part[0],x:b.origin.x,y:1-b.origin.y-b.size.height,w:b.size.width,h:b.size.height});
    }
  }
  return JSON.stringify(words);
}
